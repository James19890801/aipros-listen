import { useEffect,useLayoutEffect,useRef,useState,type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api,type User } from "../lib/api";
import { Button,Card,Input,Select } from "../components/ui";
import { MicPreflight } from "../components/MicPreflight";
import { MeetingActions,type MeetingAction } from "../components/MeetingActions";
import { MeetingSummary,copyMeetingSummary,copyMeetingText } from "../components/MeetingSummary";
import { openMeetingCapture, type MeetingCapture } from "../lib/recorder/meeting-capture";
import { RecordingEngine } from "../lib/recorder/recorder";
import { scanRecoverable,resumeUploads } from "../lib/recorder/recovery";
import type { UploadHealth } from "../lib/recorder/upload-manager";

type Entry={id:string;title:string;started:number;stopped:number|null;stage:string;interrupted:number};
type Line={key:string;at:number;text:string};
type Track={id:string;at:number;ready:boolean;uploaded:number;finalized?:number;expected:number|null;seconds:number};
type Detail={id:string;title:string;started:number;stopped:number|null;interrupted:boolean;template:string;summary:string|null;summaryState:string;error:string|null;asrConfigured:boolean;summaryConfigured:boolean;lines:Line[];lineCursor?:number;lineDelta?:boolean;lineRevision?:string;rebuild?:{status:"running"|"ready"|"failed";processed:number;total:number;error?:string|null};previousVersion?:string;finalPass?:{status:"draft"|"waiting_archive"|"running"|"ready"|"failed";error?:string|null};archive?:{status:"queued"|"sealing"|"ready"|"failed";error?:string|null};partial?:Line[];tracks:Track[];pendingAudio:number;asrError?:string};
type Settings={asrMode?:"local"|"cloud";asrKind?:"multipart"|"bailian-audio"|"bailian-stream";summaryKind?:"chat"|"bailian-app"|"bailian-managed";asrUrl?:string;asrModel?:string;language?:string;summaryUrl?:string;summaryModel?:string;template?:string;hasAsrKey?:boolean;hasSummaryKey?:boolean};
type Start={id:string;sessionId:string;token:string;started:number;serverNow:number};
type Native={id:string;started:number;phase:"starting"|"recording"|"saving"|"finished"|"failed";linked:boolean;note:string|null;parts:number};
type Live={id:string;engine:RecordingEngine;capture:MeetingCapture;release:()=>void;started:number;stopping:boolean;lastAudioAt:number;captureGap:boolean};
const M="/api/local/meetings";
const inApp=window.location.port==="4122";
const chatKey="james-ears-chat-bridge";
const currentBridge=()=>{
 if(!inApp||window.parent===window)return "";
 const nonce=new URLSearchParams(window.location.search).get("bridge");
 if(nonce&&/^[0-9a-f-]{36}$/i.test(nonce)){sessionStorage.setItem(chatKey,nonce);return nonce;}
 return sessionStorage.getItem(chatKey)||"";
};
const STOP_PENDING="tributary-solo-stop-v1";
const HOUR_LIMIT=4*3600000;
const timecode=(ms:number)=>new Date(Math.max(0,ms)).toISOString().slice(11,19);
const errorText=(e:unknown)=>e instanceof Error?e.message:"操作失败，请重试。";
function download(name:string,text:string){
 const url=URL.createObjectURL(new Blob([text],{type:"text/plain;charset=utf-8"}));
 const a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);
}
async function acquire():Promise<()=>void>{
 if(!navigator.locks)throw new Error("请用桌面 Chrome 或 Edge 打开");
 return new Promise((resolve,reject)=>{
  navigator.locks.request("tributary-microphone", {ifAvailable:true}, lock=>{
    if(!lock){reject(new Error("另一个标签页正在录音"));return;}
    return new Promise<void>(done=>resolve(done));
  }).catch(reject);
 });
}
export function LocalMeetingPage({user,onLogout}:{user:User;onLogout:()=>void}){
 const [list,setList]=useState<Entry[]>([]);
 const [selected,setSelected]=useState<string|null>(null);
 const [detail,setDetail]=useState<Detail|null>(null);
 const [title,setTitle]=useState("");
 const [template,setTemplate]=useState("");
 const [templateDirty,setTemplateDirty]=useState(false);
 const [health,setHealth]=useState<UploadHealth|null>(null);
 const [mic,setMic]=useState("");
 const [showAudioSettings,setShowAudioSettings]=useState(false);
 const [preflight,setPreflight]=useState(false);
 const [devices,setDevices]=useState<MediaDeviceInfo[]>([]);
 const [phase,setPhase]=useState<"idle"|"starting"|"recording"|"stopping">("idle");
 const [status,setStatus]=useState("");
 const [signal,setSignal]=useState<"checking"|"sound"|"quiet"|"stalled">("checking");
 const native=useRef<Native|null>(null);
 const nativeBusy=useRef(false);
 const [nativeNow,setNativeNow]=useState<Native|null>(null);
 const quietFrames=useRef(0);
 const [micLabel,setMicLabel]=useState("");
 const [error,setError]=useState("");
 const [elapsed,setElapsed]=useState(0);
 const [asrMode,setAsrMode]=useState<"local"|"cloud"|null>(null);
 const [switchingAsr,setSwitchingAsr]=useState(false);
 const [settings,setSettings]=useState<Settings|null>(null);
 const [settingsError,setSettingsError]=useState("");
 const [showAll,setShowAll]=useState(false);
 const [showTemplate,setShowTemplate]=useState(false);
 const [showName,setShowName]=useState(false);
 const historyPreference="james-ears-history-v2";
 const narrowQuery=inApp?"(max-width: 560px)":"(max-width: 760px)";
 const isNarrow=()=>window.matchMedia(narrowQuery).matches;
 const [narrow,setNarrow]=useState(isNarrow);
 const [showHistory,setShowHistory]=useState(()=>window.location.hash==="#recordings"||(!isNarrow()&&localStorage.getItem(historyPreference)!=="closed"));
 const [chatBridge]=useState(currentBridge);
 const [chatError,setChatError]=useState("");
 const [chatLinking,setChatLinking]=useState(false);
 const [actionNotice,setActionNotice]=useState("");
 const actionTimer=useRef<number|undefined>(undefined);
 const paper=useRef<HTMLDivElement>(null);
 const [showAudio,setShowAudio]=useState(false);
 const historyVisible=showHistory;
 useEffect(()=>{
   if(!chatBridge)return;
   const receive=(e:MessageEvent)=>{
    if(e.source!==window.parent||!e.data||e.data.type!=="ears-chat-status"||e.data.nonce!==chatBridge)return;
    setChatLinking(e.data.status==="loading");
    setChatError(e.data.status==="error"?(typeof e.data.message==="string"&&!/Desktop binding/i.test(e.data.message)?e.data.message.slice(0,160):"问答暂时断开。原文和总结不受影响。"):"");
   };
   window.addEventListener("message",receive);
   window.parent.postMessage("james-ears-ready","*");
   return ()=>window.removeEventListener("message",receive);
 },[chatBridge]);
 useEffect(()=>{
   if(!chatBridge||!selected)return;
   setChatError("");setChatLinking(false);
   window.parent.postMessage({type:"ears-meeting-selected",nonce:chatBridge,meetingId:selected},"*");
 },[selected,chatBridge]);
 useEffect(()=>()=>window.clearTimeout(actionTimer.current),[]);
 function notifyAction(message:string){
   window.clearTimeout(actionTimer.current);setActionNotice(message);
   actionTimer.current=window.setTimeout(()=>setActionNotice(""),3000);
 }
 const [query,setQuery]=useState("");
 const [search,setSearch]=useState<{key:string;items:Entry[];more:boolean;fallback:boolean}|null>(null);
 const [searchError,setSearchError]=useState("");
 const [choice,setChoice]=useState<{id:string;tab:"summary"|"transcript"}|null>(null);
 const pinned=useRef(true);
 const pane=useRef<HTMLDivElement>(null);
 const historyButton=useRef<HTMLButtonElement>(null);
 const searchField=useRef<HTMLInputElement>(null);
 const recordPanel=useRef<HTMLDivElement>(null);
 const scrollByMeeting=useRef(new Map<string,number>());
 useEffect(()=>{
   const media=window.matchMedia(narrowQuery);
   const resize=()=>{setNarrow(media.matches);setShowHistory(!media.matches&&localStorage.getItem(historyPreference)!=="closed");};
   const hash=()=>{if(window.location.hash==="#recordings")setShowHistory(true);};
   media.addEventListener("change",resize);window.addEventListener("hashchange",hash);
   return ()=>{media.removeEventListener("change",resize);window.removeEventListener("hashchange",hash);};
 },[]);
 function toggleHistory(show:boolean,focusBack=false){
   setShowHistory(show);
   if(!narrow)localStorage.setItem(historyPreference,show?"open":"closed");
   if(focusBack)requestAnimationFrame(()=>historyButton.current?.focus());
   if(show&&narrow)requestAnimationFrame(()=>searchField.current?.focus());
 }
 useEffect(()=>{
   const key=query.trim();setSearchError("");
   if(!key){setSearch(null);return;}
   const abort=new AbortController();
   const timer=setTimeout(async()=>{
     try {
       const r=await fetch(M+"?q="+encodeURIComponent(key),{signal:abort.signal,cache:"no-store"});
       if(!r.ok)throw new Error("搜索暂不可用");
       const data=await r.json() as {meetings:Entry[];matchedQuery?:string;hasMore?:boolean};
       if(data.matchedQuery===key)setSearch({key,items:data.meetings,more:!!data.hasMore,fallback:false});
       else setSearch({key,items:data.meetings.filter(m=>(m.title+" "+new Date(m.started).toLocaleString("zh-CN",{hour12:false})).toLowerCase().includes(key.toLowerCase())),more:false,fallback:true});
     }catch(e){if(!abort.signal.aborted)setSearchError(errorText(e));}
   },190);
   return ()=>{clearTimeout(timer);abort.abort();};
 },[query]);
 useEffect(()=>{setShowTemplate(false);setShowAudio(false);setChoice(null);setActionNotice("");},[selected]);
 const live=useRef<Live|null>(null), selection=useRef<string|null>(null), recovered=useRef(new Set<string>());
 const transcriptCursor=useRef<{id:string;seq:number;rev:string;fullAt:number}|null>(null);
 const updating=useRef(false), stopBusy=useRef(false);
 useEffect(()=>{
   const md=navigator.mediaDevices;
   if(!md?.enumerateDevices)return;
   let alive=true;
   const scan=()=>void md.enumerateDevices().then(rows=>{if(alive)setDevices(rows.filter(d=>d.kind==="audioinput"&&d.deviceId&&d.deviceId!=="default"));}).catch(()=>undefined);
   scan();md.addEventListener("devicechange",scan);
   return ()=>{alive=false;md.removeEventListener("devicechange",scan);};
 },[phase]);
 const refresh=async (liveOnly=false, allowDelta=liveOnly)=>{
  if(updating.current)return;updating.current=true;
  try{
   let id=selection.current;
   if(!liveOnly||!id){
     const l=await api<{meetings:Entry[]}>(M);setList(l.meetings);
     id=selection.current || l.meetings[0]?.id || null;
     if(!id)return;
     if(!selection.current){selection.current=id;setSelected(id);}
   }
   const cursor=transcriptCursor.current;
   const incremental=allowDelta&&cursor?.id===id&&Date.now()-cursor.fullAt<20000;
   const d=await api<Detail>(M+"/"+id+(incremental?"?after="+cursor.seq+"&rev="+encodeURIComponent(cursor.rev):""));
   if(selection.current!==id)return;
   transcriptCursor.current=typeof d.lineCursor==="number"?{id,seq:d.lineCursor,rev:d.lineRevision??"",fullAt:d.lineDelta&&cursor?cursor.fullAt:Date.now()}:null;
   setDetail(prev=>{
     if(!d.lineDelta||!prev||prev.id!==id)return d;
     if(!d.lines.length)return {...d,lines:prev.lines};
     const merged=new Map(prev.lines.map(l=>[l.key,l]));
     d.lines.forEach(l=>merged.set(l.key,l));
     return {...d,lines:[...merged.values()].sort((a,b)=>a.at-b.at||a.key.localeCompare(b.key))};
   });
  }catch(e){setStatus("页面暂未连到服务，已存的录音不会被清除。 "+errorText(e));}
  finally{updating.current=false;}
 };
 const syncStop=async ()=>{
   const stored=localStorage.getItem(STOP_PENDING);
   if(!stored||stopBusy.current)return;
   stopBusy.current=true;
   try{
     const item=JSON.parse(stored) as {id:string;interrupted:boolean};
     await api(M+"/"+item.id+"/stop",{body:{interrupted:item.interrupted}});
     if(localStorage.getItem(STOP_PENDING)===stored)localStorage.removeItem(STOP_PENDING);
     setStatus("录制已结束，继续等待保存回执和原文。");
     void refresh();
   }catch{setStatus("已停止录音；结束确认会在服务恢复后补交。");}
   finally{stopBusy.current=false;}
 };
 const recover=async()=>{
   if(live.current)return;
   const run=async()=>{
     for(const item of await scanRecoverable(true)){
       if(recovered.current.has(item.meta.localId))continue;
       recovered.current.add(item.meta.localId);
       setStatus("正在接着上传关闭页面前已保存的录音。");
       const launch=()=>new Promise<void>(done=>{
         resumeUploads([item],(_id,h)=>{setHealth(h);if(h.state==="failed"){
           setError("补传未通过校验，已保留本地音频。");done();
         }},()=>{
           recovered.current.delete(item.meta.localId);setStatus("上次保存在本机的分片已补传。");void refresh();done();
         });
       });
       void navigator.locks.request("tributary-recovery:"+item.meta.localId,{ifAvailable:true},async lock=>{
         if(lock)await launch();else recovered.current.delete(item.meta.localId);
       }).catch(()=>recovered.current.delete(item.meta.localId));
     }
   };
   try{
     if(navigator.locks)await navigator.locks.request("tributary-microphone",{ifAvailable:true},async l=>{if(l)await run();});
   }catch(e){setError(errorText(e));}
 };
 useEffect(()=>{
   void refresh();void recover();void syncStop();
   void api<Settings>("/api/local/settings").then(x=>setAsrMode(x.asrMode??"cloud")).catch(()=>undefined);
   const timer=setInterval(()=>{if(!live.current)void refresh(false,true);void syncStop();},1800);
   const online=()=>{void syncStop();void recover();void refresh();};
   const unload=(event:BeforeUnloadEvent)=>{if(live.current){event.preventDefault();}};
   window.addEventListener("online",online);window.addEventListener("beforeunload",unload);
   return ()=>{clearInterval(timer);window.removeEventListener("online",online);window.removeEventListener("beforeunload",unload);};
 },[]);
 useEffect(()=>{if(detail?.id===selected&&!templateDirty)setTemplate(detail.template);},[detail?.id,detail?.template,selected,templateDirty]);
 function applyNative(n:Native|null){
   const previous=native.current;
   native.current=n;
   setNativeNow(n);
   if(!n)return;
   if(n.phase==="recording"){setMicLabel("Mac 麦克风");setElapsed(Date.now()-n.started);}
   setPhase(n.phase==="saving"?"stopping":n.phase==="failed"||n.phase==="finished"?"idle":n.phase);
   if(n.note)setStatus(n.note);
   if(n.phase==="failed")setError(n.note||"麦克风没有开始录音。");
   if(n.linked && (n.phase==="recording"||n.phase==="saving") && (!previous?.linked || previous.id!==n.id))focus(n.id);
   if(n.phase==="finished"&&previous?.phase!=="finished")void refresh();
 }
 useEffect(()=>{
   if(!inApp)return;
   let removed=false;
   const poll=async()=>{
    if(nativeBusy.current)return;
    try {const next=await api<Native|null>("/_ears/status");if(!removed&&!nativeBusy.current)applyNative(next);}
    catch(e){if(!removed)setStatus("未连接本机录音组件："+errorText(e));}
   };
   void poll();
   const timer=setInterval(()=>void poll(),900);
   return ()=>{removed=true;clearInterval(timer);};
 },[]);

 useEffect(()=>{
   if(phase!=="recording")return;
   const painted=setInterval(()=>void refresh(true),750);
   const timer=setInterval(()=>{
      const s=live.current;if(!s)return;
      setElapsed(Date.now()-s.started);
      if(Date.now()-s.started>=HOUR_LIMIT)void stop(false);
      else if(!s.engine.isRecording)void stop(true);
      else if(!s.capture.alive())checkSource();
      else if(Date.now()-s.lastAudioAt>4500){
        s.captureGap=true;
        setSignal("stalled");
      }

   },700);
   return ()=>{clearInterval(timer);clearInterval(painted);};
 },[phase]);
 function focus(id:string){
   if(live.current&&live.current.id!==id)return;
   selection.current=id;transcriptCursor.current=null;setSelected(id);setDetail(null);setTemplateDirty(false);setShowAll(false);void refresh();
 }
 async function begin(existing?:Entry){
  if(live.current||phase!=="idle")return;
  if(inApp){
    if(nativeBusy.current)return;
    nativeBusy.current=true;setPhase("starting");setStatus("");setError("");
    try{applyNative(await api<Native>("/_ears/start",{body:{}}));}
    catch(e){setPhase("idle");setError(errorText(e));}
    finally{nativeBusy.current=false;}
    return;
  }
  if(localStorage.getItem(STOP_PENDING)){setError("上次停录还未收到服务确认，请等网络恢复。");return;}
  setPhase("starting");setError("");setHealth(null);setStatus("");setSignal("checking");quietFrames.current=0;setMicLabel("");
  let capture:MeetingCapture|undefined, release:(()=>void)|undefined, id:string|undefined;
  try{
   release=await acquire();
   const quota=await navigator.storage?.estimate?.();
   if(quota?.quota&&quota.quota-(quota.usage||0)<520e6)throw new Error("浏览器可用空间不足，暂不开始长录。");
   void navigator.storage?.persist?.().catch(()=>false);
   capture=await openMeetingCapture(mic);
   setMicLabel(capture.micLabel);
   if(existing&&Date.now()-existing.started>=HOUR_LIMIT)throw new Error("这场会议已超过 4 小时，请结束并新建一场。");
   const body={id:existing?.id??crypto.randomUUID(),title:title.trim(),resume:!!existing};
   let issued:Start;const before=Date.now();
   try{issued=await api<Start>(M,{body});}
   catch(e){if(e instanceof TypeError){issued=await api<Start>(M,{body});}else throw e;}
   id=issued.id;focus(id);
   const engine=new RecordingEngine({sessionId:issued.sessionId,participantToken:issued.token,preset:"audio",solo:true,
      onAggregateHealth:setHealth,
      onError:(m)=>{setError(m);if(live.current&&!live.current.stopping)void stop(true);}});
   live.current={id,engine,capture,release,started:Date.now()-Math.max(0,issued.serverNow-issued.started),stopping:false,lastAudioAt:Date.now(),captureGap:false};
   await engine.startPcmTrack(id,issued.started,issued.serverNow-Math.round((before+Date.now())/2),capture.stream,(rms,peak)=>{
     const recording=live.current;
     if(!recording||recording.id!==id||recording.stopping)return;
     const time=Date.now();
     if(time-recording.lastAudioAt>4500){recording.captureGap=true;quietFrames.current=0;}
     recording.lastAudioAt=time;
     if(rms>0.0012||peak>0.012){quietFrames.current=0;setSignal("sound");}
     else if(++quietFrames.current>=4)setSignal("quiet");
     else setSignal(x=>x==="stalled"?"checking":x);
   });
   if(!engine.isRecording||!capture.alive())throw new Error("麦克风未进入录音状态");
   for(const t of capture.stream.getAudioTracks())t.addEventListener("ended",checkSource,{once:true});
   setElapsed(0);setPhase("recording");setStatus("录音保存在本机，网络中断时会等待补传。");void refresh();
  }catch(e){
   if(live.current&&live.current.id===id) await stop(true);
   else {capture?.close();release?.();setPhase("idle");}
   setError(errorText(e));
  }
 }
 function checkSource(){
   const r=live.current;
   if(!r||r.stopping||r.capture.alive())return;
   setError("麦克风已断开，已采集的录音会保留。");void stop(true);
 }
 async function stop(interrupted:boolean){
   if(inApp){
    if(nativeBusy.current)return;
    nativeBusy.current=true;setPhase("stopping");
    try{applyNative(await api<Native>("/_ears/stop",{body:{}}));}
    catch(e){setError(errorText(e));}
    finally{nativeBusy.current=false;}
    return;
   }
   const r=live.current;if(!r||r.stopping)return;
   interrupted=interrupted||r.captureGap||(Date.now()-r.lastAudioAt>4500);
   r.stopping=true;setPhase("stopping");
   r.engine.stopAll();r.capture.close();
   live.current=null;r.release();setPhase("idle");
   localStorage.setItem(STOP_PENDING,JSON.stringify({id:r.id,interrupted}));
   setStatus(interrupted?"录音已中断，未采到的时间不会补成静音。":"录音已停止，正在等最后一片保存。");
   await syncStop();void refresh();
 }
 function closeOrphan(){
   if(!selected)return;
   localStorage.setItem(STOP_PENDING,JSON.stringify({id:selected,interrupted:true}));
   void syncStop();void recover();
 }
 async function saveTemplate(){
    if(!detail||!template.trim())return;
    try{await api(M+"/"+detail.id+"/summary",{body:{template}});setTemplateDirty(false);setStatus(detail.stopped?"已安排重新生成，原文不变。":"已保存本场模板；停止并转写后自动生成。");await refresh();}
    catch(e){setError(errorText(e));}
 }
 async function changeAsr(){
   if(!asrMode||switchingAsr)return;
   const next=asrMode==="local"?"cloud":"local";
   if(next==="cloud"&&!window.confirm("切到云端转写？尚未定稿的音频和之后的新音频会发给已配置的云端 ASR。已定稿原文不会重转。"))return;
   setSwitchingAsr(true);setError("");
   try{
     await api("/api/local/settings",{body:{asrMode:next}});
     setAsrMode(next);setStatus(next==="local"?"已切到本地转写，不自动回退到云端。":"已切到云端转写。");
     await refresh();
   }catch(e){setError(errorText(e));}finally{setSwitchingAsr(false);}
 }
 async function openSettings(){
  try{setSettingsError("");setSettings(await api<Settings>("/api/local/settings"));}
  catch(e){setError(errorText(e));}
 }
 async function saveSettings(e:FormEvent<HTMLFormElement>){
   e.preventDefault();setSettingsError("");
   const fd=new FormData(e.currentTarget);
   const data=Object.fromEntries([...fd].filter(([key,value])=>!["asrKey","summaryKey"].includes(key)||!!value));
   for(const [clear,key] of [["clearAsr","asrKey"],["clearSummary","summaryKey"]]){if(fd.has(clear))data[key]="";delete data[clear];}
   try{await api("/api/local/settings",{body:data});setSettings(null);setStatus("已保存本机模型设置。");void refresh();}
   catch(e){setSettingsError(errorText(e));}
 }
 async function rebuildTranscript(){
   if(!detail?.stopped||detail.pendingAudio||detail.rebuild?.status==="running")return;
   if(!window.confirm("用本机保存的录音重新转写？音频不上传给转写服务。新原文完整后才切换并按当前模板重新总结，旧版本会保留。"))return;
   try{
    await api(M+"/"+detail.id+"/rebuild",{body:{}});
    setStatus("已安排从保存的录音重新转写，当前原文和总结暂不变。");
    await refresh();
   }catch(e){setError(errorText(e));}
 }
 async function exportPrevious(){
   if(!detail?.previousVersion)return;
   try{
    const v=await api<{lines:{at:number;text:string}[];summary:string|null}>(M+"/"+detail.id+"/previous/"+detail.previousVersion);
    download(detail.title+"-上一版.md", "# 原文\n"+v.lines.map(l=>timecode(l.at)+" "+l.text).join("\n")+(v.summary?"\n\n# 会后总结\n"+v.summary:""));
   }catch(e){setError(errorText(e));}
 }
 const d=detail?.id===selected?detail:null, active=list.find(m=>m.stopped===null);
 const resumable=!!d&&!d.stopped&&phase==="idle";
 const audioUploaded=d?.tracks.reduce((n,t)=>n+t.uploaded,0)??0;
 const transcriptFinalized=d?.tracks.reduce((n,t)=>n+(t.finalized??0),0)??0;
 const waitingTranscript=!!d?.stopped&&audioUploaded>transcriptFinalized&&!d.pendingAudio&&d.asrConfigured;
 const finalNotReady=!!d?.finalPass&&d.finalPass.status!=="ready";
 const summaryStage=!d?"尚未开始":!d.stopped?"录音结束后生成":d.finalPass?.status==="failed"?"原文未定稿":d.finalPass?.status==="waiting_archive"?"等待录音封存":d.finalPass?.status==="running"?"正在从录音定稿":d.rebuild?.status==="running"?"正在从录音重新转写":d.summaryState==="ready"?"已完成":d.summaryState==="running"?"生成中":d.summaryState==="pending_remote"?"百炼生成中":d.summaryState==="failed"?"生成失败":d.pendingAudio?"等待音频保存":!d.asrConfigured?"请先配置 ASR":!d.summaryConfigured?"请配置总结模型":waitingTranscript?"正在补齐原文":"等待自动总结";
 const visibleLines=showAll?d?.lines:d?.lines.slice(-180);
 const activeCapture=phase!=="idle";
 const tab=d?.stopped?(choice?.id===d.id?choice.tab:"summary"):"transcript";
 const scrollKey=(d?.id??"empty")+":"+tab;
 const searched=search?.key===query.trim()?search:null;
 const historyItems=query.trim()?searched?.items??[]:list;
 const transcriptText=()=>d?(d.interrupted?"【音频存在中断】\n":"")+d.lines.map(l=>timecode(l.at)+" "+l.text).join("\n"):"";
 const onCopy=async(raw:boolean)=>{
   try {
    if(tab==="summary"&&d?.summary&&paper.current)notifyAction(await copyMeetingSummary(paper.current,d.summary,raw));
    if(tab==="transcript"&&d?.lines.length){await copyMeetingText(transcriptText());notifyAction("已复制原文");}
   }catch{notifyAction("复制未成功，可选中文字后复制。");}
 };
 const reveal=(kind:"audio"|"template")=>{
   if(kind==="audio")setShowAudio(x=>!x);else setShowTemplate(x=>!x);
   pane.current?.scrollTo({top:0});
 };
 const exportCurrent=()=>{
   if(tab==="summary"&&d?.summary)download(d.title+"-总结.md",d.summary);
   if(tab==="transcript"&&d?.lines.length)download(d.title+"-逐字稿.txt",transcriptText());
 };
 const canExport=!!(tab==="summary"?d?.summary:d?.stopped&&d.lines.length);
 const actions:MeetingAction[]=d?(tab==="summary"?[
  ...(d.summary?[{id:"text",label:"复制全文",run:()=>onCopy(false)},{id:"md",label:"复制 Markdown",run:()=>onCopy(true)},...(inApp?[{id:"save-summary",label:"导出总结",run:exportCurrent}]:[])]:[]),
  {id:"template",label:showTemplate?"收起总结模板":"修改本场总结模板",run:()=>reveal("template")},
 ]:[
  ...(d.lines.length?[{id:"text",label:"复制原文",run:()=>onCopy(false)},...(inApp||!canExport?[{id:"save-lines",label:"导出原文",run:()=>download(d.title+"-逐字稿.txt",transcriptText())}]:[])]:[]),
  ...(d.stopped&&(d.archive||d.tracks.some(t=>t.ready&&t.seconds>0))?[{id:"audio",label:showAudio?"收起录音":"回听与下载录音",run:()=>reveal("audio")}]:[]),
  ...(!d.stopped?[{id:"template",label:showTemplate?"收起本场模板":"本场总结模板",run:()=>reveal("template")}]:[]),
  ...(d.stopped&&!d.pendingAudio&&d.tracks.some(t=>t.ready&&t.uploaded>0)?[{id:"redo",label:"从录音重新转写",disabled:d.rebuild?.status==="running",run:rebuildTranscript}]:[]),
  ...(d.previousVersion?[{id:"previous",label:"导出上一版",run:exportPrevious}]:[]),
  ...(d.asrError?[{id:"retry",label:"补转失败段",run:()=>void api(M+"/"+d.id+"/retry",{body:{}}).then(()=>refresh()).catch(e=>setError(errorText(e)))}]:[]),
 ]):[];
 const routineStatus=status==="录音已保存在本机。"||status==="录制已结束，继续等待保存回执和原文。";

 useLayoutEffect(()=>{
   const box=pane.current;if(!box)return;
   const previous=scrollByMeeting.current.get(scrollKey);
   box.scrollTop=previous??0;
   pinned.current=previous===undefined || box.scrollHeight-box.scrollTop-box.clientHeight<96;
 },[scrollKey]);
 useLayoutEffect(()=>{
   const box=pane.current;if(box&&phase==="recording"&&tab==="transcript"&&pinned.current)box.scrollTop=box.scrollHeight;
 },[d?.lines.length,d?.partial?.[0]?.text,phase,tab]);
 function chooseTab(next:"summary"|"transcript") {
   if(!d?.stopped)return;
   setChoice({id:d.id,tab:next});setShowTemplate(false);
 }
 return (
 <div lang="zh-CN" className={"meeting-shell ears-shell ears-fixed bg-ink text-gray-100"+(inApp?" ears-embedded":"")}>
  <header className="ears-bar"><div className="ears-bar-inner">
   <div className="flex min-w-0 items-center gap-2.5">
    <button ref={historyButton} className="ears-rail-toggle" type="button" aria-label={historyVisible?"收起历史会议":"展开历史会议"} aria-controls="recordings" aria-expanded={historyVisible} onClick={()=>toggleHistory(!showHistory)}>
     <svg viewBox="0 0 20 20" aria-hidden="true" fill="none"><rect x="2.75" y="3.75" width="14.5" height="12.5" rx="2" stroke="currentColor" strokeWidth="1.5"/><path d="M7.25 4v12" stroke="currentColor" strokeWidth="1.5"/></svg>
    </button>
    <span className="ears-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="M3 12h3l2-6 3 12 3-10 2 4h5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg></span>
    <span className="truncate text-[15px] font-semibold">AIPROS 聆听</span>
   </div>
   <div className="ears-top-actions">
   <details className="meeting-menu">
    <summary aria-label="打开设置" className="cursor-pointer rounded-lg px-3 py-2 text-sm font-medium">设置 <span aria-hidden="true">⌄</span></summary>
    <div className="meeting-menu-panel">
     <p className="px-3 pb-2 pt-1 text-xs text-gray-400">{user.name} · 个人录音台</p>
     {!inApp&&<><button onClick={()=>{setShowAudioSettings(true);recordPanel.current?.scrollIntoView({block:"start"});}}>音频来源</button>
     <button onClick={()=>setPreflight(true)}>麦克风试录</button></>}
     <button disabled={phase!=="idle"||!!active} onClick={()=>{setShowName(true);requestAnimationFrame(()=>pane.current?.scrollTo({top:0}));}}>下一场会议命名</button>
     <button onClick={()=>void openSettings()}>模型与默认模板</button>
     <button disabled={!asrMode||switchingAsr||phase!=="idle"} onClick={()=>void changeAsr()}>{switchingAsr?"切换中…":asrMode==="local"?"本地转写 · 切换":asrMode==="cloud"?"云端转写 · 切换":"转写方式"}</button>
     {window.top===window.self&&<Link to="/studios">原版工作室</Link>}
     <button onClick={()=>{if(chatBridge)window.parent.postMessage({type:"ears-meeting-selected",nonce:chatBridge,meetingId:null},"*");onLogout();}} disabled={phase!=="idle"}>退出登录</button>
    </div>
   </details>
   </div>
  </div></header>
  <main className={"ears-main-frame "+(historyVisible?"ears-with-history":"")}>
   {narrow&&historyVisible&&<button className="ears-drawer-shade" type="button" aria-label="关闭历史侧栏" onClick={()=>toggleHistory(false,true)}/>}
   {historyVisible&&<aside id="recordings" className="ears-history-rail" aria-label="历史会议" onKeyDown={e=>{if(e.key==="Escape"){e.stopPropagation();toggleHistory(false,true);}}}>
    <div className="ears-history-head">
     <div className="flex items-center justify-between gap-2"><h2 className="text-sm font-semibold">历史会议</h2><button type="button" className="ears-rail-toggle" aria-label="关闭历史会议侧栏" onClick={()=>toggleHistory(false,true)}>×</button></div>
     <label className="ears-search">
      <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="8.75" cy="8.75" r="4.75" stroke="currentColor" strokeWidth="1.5"/><path d="m12.2 12.2 3.3 3.3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>
      <input ref={searchField} type="search" aria-label="搜索会议" placeholder="会议名或日期" maxLength={120} value={query} onChange={e=>setQuery(e.target.value)}/>
     </label>
    </div>
    <div className="ears-history-scroll" role="region" aria-label="历史会议列表">
     {query.trim()&&(searchError?<p className="ears-history-note" role="alert">{searchError}</p>:!searched?<p className="ears-history-note" role="status">正在搜索…</p>:searched.items.length===0?<p className="ears-history-note">没有匹配的会议。</p>:null)}
     {searched?.fallback&&<p className="ears-history-note">暂时仅搜索最近会议。</p>}
     {historyItems.map(m=><button key={m.id} aria-current={selected===m.id?"page":undefined} disabled={activeCapture&&selected!==m.id} onClick={()=>{if(selection.current!==m.id)focus(m.id);if(narrow)toggleHistory(false,true);}} className={"ears-history-item "+(selected===m.id?"selected":"")}>
      <span className="block truncate font-medium">{m.title}</span><time className="mt-1 block truncate text-xs text-gray-400" dateTime={new Date(m.started).toISOString()}>{new Date(m.started).toLocaleString("zh-CN",{hour12:false})} · {m.stopped?"已结束":"未结束"}</time></button>)}
     {!query.trim()&&!list.length&&<p className="ears-history-note">录完的会议会出现在这里。</p>}
     {searched?.more&&<p className="ears-history-note">显示前 60 条，输入更具体的名称或日期可缩小范围。</p>}
    </div>
   </aside>}
   <section className="ears-current">
    <header className="ears-doc-head" ref={recordPanel}>
     <div className="ears-title-row">
      <div className="min-w-0">
       <div className="meeting-eyebrow"><span aria-hidden="true" className={phase==="recording"?"ears-state live":"ears-state"}></span>{phase==="recording"?"正在录音":phase==="starting"?"正在启动":phase==="stopping"?"正在保存":resumable?"录音未结束":d?.stopped?"会议记录":"会议录音"}{phase==="recording"&&<span role="timer" className="ml-2 font-mono tabular-nums">{timecode(elapsed)}</span>}</div>
       <h1 className="ears-meeting-title" title={d?.title}>{d?.title||"开始一场记录"}</h1>
      </div>
      <div className="ears-doc-actions">
     {!active&&phase==="idle"&&<Button className="ears-record" onClick={()=>void begin()}><svg aria-hidden="true" viewBox="0 0 20 20" fill="none"><rect x="7" y="2.5" width="6" height="10" rx="3" stroke="currentColor" strokeWidth="1.45"/><path d="M5 9.5a5 5 0 0 0 10 0M10 14.5v3" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round"/></svg>开始录音</Button>}
     {phase==="recording"&&<Button variant="rec" onClick={()=>void stop(false)}>结束录音</Button>}
     {active&&phase==="idle"&&!resumable&&<Button onClick={()=>focus(active.id)}>查看正在进行的录音</Button>}
     {phase==="starting"&&<p className="text-sm text-accent-2" role="status">正在打开麦克风… {inApp&&<small>首次请查看 macOS 权限提示</small>}</p>}
     {phase==="stopping"&&<p className="text-sm text-accent-2" role="status">正在保存录音…</p>}

      </div>
     </div>
     {d&&<div className="ears-subnav">
      <div role="tablist" aria-label="会议内容" className="ears-tabs" onKeyDown={e=>{if(d.stopped&&["ArrowLeft","ArrowRight","Home","End"].includes(e.key)){e.preventDefault();const next=e.key==="Home"?"summary":e.key==="End"?"transcript":tab==="summary"?"transcript":"summary";chooseTab(next);requestAnimationFrame(()=>document.getElementById("ears-tab-"+next)?.focus());}}}>
       {d.stopped&&<button role="tab" type="button" id="ears-tab-summary" aria-selected={tab==="summary"} aria-controls="ears-document-pane" tabIndex={tab==="summary"?0:-1} onClick={()=>chooseTab("summary")}>会后总结</button>}
       <button role="tab" type="button" id="ears-tab-transcript" aria-selected={tab==="transcript"} aria-controls="ears-document-pane" tabIndex={tab==="transcript"?0:-1} onClick={()=>chooseTab("transcript")}>{d.stopped?"原文":"实时原文"}</button>
      </div>
      <div className="ears-subtools">
       {phase==="recording"&&<span className="ears-substatus">{inApp?(nativeNow?.parts?"正在保存":"等待音频"):signal==="stalled"?"收音中断":signal==="quiet"?"暂未检测到声音":micLabel||"麦克风"}</span>}
       {d.stopped&&<span className="ears-substatus">{tab==="summary"&&d.summaryState!=="ready"?summaryStage:d.pendingAudio?"音频待补传":d.archive?.status==="ready"?"录音已保存":"录音已结束"}</span>}
       {!inApp&&canExport&&<button type="button" className="ears-export" onClick={exportCurrent}>{tab==="summary"?"导出总结":"导出原文"}</button>}
       {chatLinking&&<span className="ears-substatus" role="status">问答连接中</span>}
       {chatError&&<button type="button" className="ears-export" aria-label="重连会议问答" title={chatError} onClick={()=>{setChatError("");setChatLinking(true);window.parent.postMessage({type:"ears-meeting-selected",nonce:chatBridge,meetingId:selected},"*");}}>重连问答</button>}
       <MeetingActions key={d.id+":"+tab} actions={actions} name={tab==="summary"?"总结操作":"原文操作"} notice={actionNotice}/>
      </div>
     </div>}
    </header>
    <div ref={pane} className="ears-pane-scroll" id="ears-document-pane" tabIndex={0} role={d?"tabpanel":undefined} aria-labelledby={d?"ears-tab-"+tab:undefined} onScroll={e=>{const el=e.currentTarget;scrollByMeeting.current.set(scrollKey,el.scrollTop);pinned.current=el.scrollHeight-el.scrollTop-el.clientHeight<96;}}>
     <div className="ears-pane-inner">
      {error&&<p className="ears-pane-notice text-rec" role="alert">{error}</p>}
      {status&&!routineStatus&&<p className="ears-pane-notice text-gray-400" role="status">{status}</p>}
      {phase==="recording"&&signal==="stalled"&&<p role="alert" className="ears-pane-notice text-rec">没有收到新音频，请检查麦克风，先不要关闭页面。</p>}
      {resumable&&<div className="ears-pane-actions">{!inApp&&<Button onClick={()=>void begin(active??undefined)} disabled={!active}>继续录一段</Button>}<Button variant="ghost" onClick={closeOrphan}>结束这场会议</Button></div>}
      {phase==="idle"&&!active&&(showName||showAudioSettings||!d)&&<div className="ears-session-options">
       {!d&&<p className="ears-empty-copy">录制时看实时原文，结束后查看会后总结。当前仅录麦克风。</p>}
       <button className="ears-quiet" onClick={()=>setShowName(!showName)} aria-expanded={showName}><span aria-hidden="true">{showName?"−":"+"}</span> {title||"添加会议名"}</button>
       {showName&&<Input className="mt-2 max-w-sm" aria-label="下一场会议名称" placeholder="例如：项目周会" value={title} onChange={e=>setTitle(e.target.value)}/>}
       {showAudioSettings&&<label className="mt-3 block max-w-xs text-sm">麦克风<Select value={mic} onChange={setMic} options={[{value:"",label:"系统默认输入"},...devices.map((m,i)=>({value:m.deviceId,label:m.label||("音频输入 "+(i+1))}))]}/></label>}
      </div>}
      {d&&tab==="transcript"&&<>
    {d?.interrupted&&<p className="mt-3 text-sm text-amber-300">录音曾中断；缺录区间不计为已有证据。</p>}
    {d?.asrError&&<p className="mt-3 text-sm text-rec">{d.asrError}</p>}
    {d?.finalPass?.status==="waiting_archive"&&<p className="mt-3 text-sm text-gray-400" role="status">会中草稿已保存。录音封存后，会自动用整场录音重转并定稿。</p>}
    {d?.finalPass?.status==="failed"&&!d.rebuild?.error&&<p className="mt-3 text-sm text-rec" role="alert">{d.finalPass.error}</p>}
    {d?.rebuild?.status==="running"&&<p className="mt-3 text-sm text-gray-400" role="status">正在用保存在本机的录音重转：{d.rebuild.processed} / {d.rebuild.total}。完整转写后才替换原文并重做总结。</p>}
    {d?.rebuild?.status==="failed"&&<p className="mt-3 text-sm text-rec" role="alert">{d.rebuild.error}</p>}
    <div className="ears-transcript mt-4">
     {!visibleLines?.length&&!d?.partial?.length?<p className=" py-5 text-center text-sm text-gray-400">{d&&!d.asrConfigured?"未配置 ASR。音频仍会保存，可稍后补转。":d?.stopped?"暂未收到可显示的原文。录音和转写状态彼此独立。":"听到声音后，原文会陆续出现在这里。"}</p>:visibleLines?.map(l=><div key={l.key} className="flex gap-3 border-b border-edge/50 py-2.5 last:border-0"><time className="ears-time shrink-0 font-mono text-xs leading-6">{timecode(l.at)}</time><div className="min-w-0"><p className="whitespace-pre-wrap break-words text-sm leading-6">{l.text}</p></div></div>)}
     {d?.partial?.map(l=><div key={l.key} className="flex gap-3 py-2.5 text-gray-400"><time className="shrink-0 font-mono text-xs leading-6">{timecode(l.at)}</time><p className="text-sm leading-6">{l.text} <span className="text-xs">识别中</span></p></div>)}
     {d&&d.lines.length>180&&!showAll&&<button className="text-sm text-accent-2" onClick={()=>setShowAll(true)}>展开完整原文</button>}
    </div>
    {showAudio&&d.stopped&&<section className="ears-audio-open" aria-label="回听与下载录音">
    <div className="flex items-center justify-between gap-2"><strong className="text-sm">回听与下载</strong><button className="meeting-link" onClick={()=>setShowAudio(false)}>收起</button></div>
    {d?.archive&&<div className="mt-4 rounded-xl border border-edge bg-panel/40 p-3 text-sm" aria-label="录音原始档案">
      <div className="font-medium">{d.archive.status==="ready"?"原始录音已封存":d.archive.status==="failed"?"录音未能封存":d.archive.status==="sealing"?"正在封存原始录音":"等待封存原始录音"}</div>
      {d.archive.status==="ready"?<div className="mt-2 flex flex-wrap gap-3">
        <a className="text-accent-2 hover:underline" href={M+"/"+d.id+"/archive/recording.wav"}>下载整场 WAV</a>
        <a className="text-accent-2 hover:underline" href={M+"/"+d.id+"/archive/manifest.json"}>下载时间与校验清单</a>
      </div>:d.archive.status==="failed"?<><p className="mt-1 text-gray-400">{d.archive.error}</p><Button variant="ghost" onClick={()=>void api(M+"/"+d.id+"/archive/retry",{body:{}}).then(()=>refresh()).catch(e=>setError(errorText(e)))}>重新封存</Button></>:<p className="mt-1 text-gray-400">原始分片仍在本机，封存不影响转写或总结。</p>}
      {d.archive.status==="ready"&&<p className="mt-1 text-gray-400">WAV 只含真正录到的声音；未录到的时间另记在清单里。</p>}
    </div>}
    {!!d?.tracks.some(t=>t.ready&&t.seconds>0)&&<div className="mt-4 space-y-3">{d.tracks.filter(t=>t.ready&&t.seconds>0).map((t,i)=>{
      const src=M+"/"+d.id+"/wav/"+t.id;
      return <div key={t.id} className="flex flex-wrap items-center gap-3"><audio preload="none" controls className="max-w-full" src={src} aria-label={"录音段 "+(i+1)}/><a className="text-sm font-medium text-accent-2" href={src+"?download=1"}>下载 WAV {d.tracks.length>1?"· "+(i+1):""}</a></div>;
    })}</div>}
    </section>}
       {!d.stopped&&showTemplate&&<div className="mt-2"><label htmlFor="live-meeting-template" className="sr-only">本场总结模板</label><textarea value={template} onChange={e=>{setTemplateDirty(true);setTemplate(e.target.value);}} id="live-meeting-template" rows={4} className="w-full rounded-lg border border-edge bg-ink p-3 text-sm"/><Button variant="ghost" disabled={!template.trim()} onClick={()=>void saveTemplate()}>保存本场模板</Button></div>}
      </>}
      {d&&tab==="summary"&&<div id="meeting-summary-area">
    {d?.error&&<p className="mt-3 text-sm text-rec">{d.error}</p>}
    {waitingTranscript&&<p className="mt-3 text-sm text-gray-400" role="status">原文已处理 {transcriptFinalized} / {audioUploaded} 个已保存的音频分片。补齐后自动生成总结。</p>}
    {!d.summary&&<p className="ears-empty-copy">{d.summaryState==="failed"?"可以修改模板后重试，原文和录音不受影响。":"原文准备好后会自动生成总结。你可以先切换到原文查看。"}</p>}
    {showTemplate&&<><label htmlFor="meeting-template" className="mt-5 block text-sm text-gray-300">本场总结模板 · 可直接写字</label>
     <textarea id="meeting-template" rows={4} className="mt-2 w-full rounded-lg border border-edge bg-ink/65 p-3 text-sm leading-6" value={template} onChange={e=>{setTemplateDirty(true);setTemplate(e.target.value);}}/>
     <div className="mt-3 flex flex-wrap gap-2"><Button onClick={()=>void saveTemplate()} disabled={!template.trim()||d.summaryState==="running"||(d.summaryState==="pending_remote"&&!templateDirty)}>{d.stopped&&!finalNotReady?"按此模板重新生成":"保存本场模板"}</Button></div>
    </>}
    {d.summary&&<>{d.summaryState!=="ready"&&<p className="ears-pane-notice text-gray-500">正在重新生成，以下为上一个版本。</p>}<MeetingSummary value={d.summary} paper={paper}/></>}

      </div>}
     </div>
    </div>
   </section>
  </main>
  {preflight&&<MicPreflight deviceId={mic} onClose={()=>setPreflight(false)}/>}
  {settings&&<div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/65 p-4 sm:p-12"><Card className="w-full max-w-2xl !rounded-2xl !p-6" ><form onSubmit={saveSettings} className="space-y-4" aria-label="模型和默认模板">
   <div className="flex items-center justify-between"><h2 className="text-xl font-semibold">模型与默认模板</h2><Button type="button" variant="ghost" onClick={()=>setSettings(null)}>关闭</Button></div>
   <p className="text-xs leading-5 text-gray-400">没有内置模型。填入接口后相关音频或文字才会送到该地址；留空可只录音。当前仅限本机。</p>
   <div className="grid gap-4 sm:grid-cols-2">
     <label className="text-sm text-gray-300">云端 ASR 接口类型<Select value={settings.asrKind||"multipart"} onChange={v=>setSettings({...settings,asrKind:v as Settings["asrKind"]})} options={[{value:"multipart",label:"兼容音频转写（WAV multipart）"},{value:"bailian-audio",label:"阿里云百炼短音频 ASR"},{value:"bailian-stream",label:"阿里云百炼 3.1 实时流式 ASR"}]}/><input type="hidden" name="asrKind" value={settings.asrKind||"multipart"}/></label>
     <label className="text-sm text-gray-300">总结方式<Select value={settings.summaryKind||"chat"} onChange={v=>setSettings({...settings,summaryKind:v as Settings["summaryKind"]})} options={[{value:"chat",label:"兼容 Chat Completions"},{value:"bailian-app",label:"阿里云百炼应用"},{value:"bailian-managed",label:"阿里云百炼托管智能体"}]}/><input type="hidden" name="summaryKind" value={settings.summaryKind||"chat"}/></label>
   </div>
   {([["asrUrl","ASR 完整接口地址"],["asrModel","ASR 模型名（接口不要求时留空）"],["language","语言提示（可选）"],["summaryUrl","总结完整接口地址"],["summaryModel",settings.summaryKind==="bailian-managed"?"百炼智能体 ID":"总结模型名"]] as const).map(([k,label])=>
      <label key={k} className="block text-sm text-gray-300">{label}<Input name={k} className="mt-1" defaultValue={settings[k]||""} placeholder={k==="asrUrl"?(settings.asrKind==="bailian-stream"?"https://…/api-ws/v1/inference":settings.asrKind==="bailian-audio"?"…/api/v1/services/aigc/multimodal-generation/generation":"…/v1/audio/transcriptions"):k==="summaryUrl"?(settings.summaryKind==="bailian-app"?"…/api/v1/apps/实际应用ID/completion":settings.summaryKind==="bailian-managed"?"…/api/v1/agentstudio":"…/v1/chat/completions"):undefined}/></label>)}
   <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-sm">ASR 密钥<Input name="asrKey" type="password" placeholder={settings.hasAsrKey?"已保存，留空不变":"可选"}/><span className="text-xs text-gray-400"><input type="checkbox" name="clearAsr"/> 清除旧密钥</span></label>
      <label className="text-sm">总结密钥<Input name="summaryKey" type="password" placeholder={settings.hasSummaryKey?"已保存，留空不变":"可选"}/><span className="text-xs text-gray-400"><input type="checkbox" name="clearSummary"/> 清除旧密钥</span></label>
   </div>
   <label className="block text-sm text-gray-300">新会议的默认总结模板<textarea name="template" rows={4} required defaultValue={settings.template} className="mt-1 w-full rounded-lg border border-edge bg-ink p-3"/></label>
   {settingsError&&<p role="alert" className="text-sm text-rec">{settingsError}</p>}
   <Button type="submit">保存配置</Button>
  </form></Card></div>}
 </div>
 );
}
