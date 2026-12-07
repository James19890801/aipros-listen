import { useEffect,useRef,useState,type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api,type User } from "../lib/api";
import { Button,Card,Input,Select } from "../components/ui";
import { MicPreflight } from "../components/MicPreflight";
import { MeetingSummary } from "../components/MeetingSummary";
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
type Live={id:string;engine:RecordingEngine;capture:MeetingCapture;release:()=>void;started:number;stopping:boolean;lastAudioAt:number;captureGap:boolean};
const M="/api/local/meetings";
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
 const quietFrames=useRef(0);
 const [micLabel,setMicLabel]=useState("");
 const [error,setError]=useState("");
 const [elapsed,setElapsed]=useState(0);
 const [asrMode,setAsrMode]=useState<"local"|"cloud"|null>(null);
 const [switchingAsr,setSwitchingAsr]=useState(false);
 const [settings,setSettings]=useState<Settings|null>(null);
 const [settingsError,setSettingsError]=useState("");
 const [showAll,setShowAll]=useState(false);
 const live=useRef<Live|null>(null), selection=useRef<string|null>(null), recovered=useRef(new Set<string>());
 const transcriptCursor=useRef<{id:string;seq:number;rev:string;fullAt:number}|null>(null);
 const updating=useRef(false), scroll=useRef<HTMLDivElement>(null), stopBusy=useRef(false);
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
 useEffect(()=>{
   const box=scroll.current;if(box&&phase==="recording")box.scrollTop=box.scrollHeight;
 },[detail?.lines.length,detail?.partial?.[0]?.text,phase]);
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
 return (
 <div lang="zh-CN" className="min-h-screen bg-ink text-gray-100">
  <header className="border-b border-edge bg-panel/75"><div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-6 py-4">
   <div><div className="text-xs font-semibold tracking-[0.26em] text-accent-2">TRIBUTARY · LOCAL</div><p className="mt-1 text-sm text-gray-400">{user.name}的个人录音台</p></div>
   <div className="flex flex-wrap items-center gap-2"><Link to="/studios" className="rounded-lg px-3 py-2 text-sm text-gray-400 hover:bg-panel-2">原版工作室</Link><Button variant="ghost" disabled={!asrMode||switchingAsr} onClick={()=>void changeAsr()} title="点击切换转写方式，不改变总结模型">{switchingAsr?"切换中…":asrMode==="local"?"本地转写 · 切换":asrMode==="cloud"?"云端转写 · 切换":"转写方式"}</Button><Button variant="ghost" onClick={()=>void openSettings()}>模型与模板</Button><Button variant="ghost" onClick={onLogout} disabled={phase!=="idle"}>退出</Button></div>
  </div></header>
  <main className="mx-auto grid max-w-7xl items-start gap-6 px-6 py-8 lg:grid-cols-[minmax(0,1fr)_280px]">
  <div className="min-w-0 space-y-5">
   <Card className="!rounded-2xl !p-6 sm:!p-8"><div className="mb-1 text-xs font-semibold tracking-widest text-accent-2">录音 · 原文 · 总结</div>
    <h1 className="text-3xl font-bold tracking-tight">{d?.title||"记录一场会议"}</h1>
    <p className="mt-2 text-sm text-gray-400">{phase==="recording"?"音频分片先保存在本机，再上传。":d?.stopped?"回看原文、下载录音，或换个模板重新总结。":"只录麦克风。需要录到网页声音时，请用扬声器外放。"}</p>
    {phase==="recording"&&<div role="timer" className="mt-5 font-mono text-4xl tabular-nums text-white">● {timecode(elapsed)}</div>}
    {phase==="idle"&&(!active||resumable)&&<div className="mt-3">
     <button className="text-xs text-gray-400 hover:text-gray-200" type="button" onClick={()=>setShowAudioSettings(x=>!x)} aria-expanded={showAudioSettings}>音频设置</button>
     <button type="button" className="ml-4 text-xs text-accent-2 hover:underline" onClick={()=>setPreflight(true)}>麦克风试录</button>
     {showAudioSettings&&<label className="mt-2 block max-w-xs text-sm text-gray-300">麦克风
       <Select value={mic} onChange={setMic} options={[{value:"",label:"系统默认输入"},...devices.map((d,i)=>({value:d.deviceId,label:d.label||("音频输入 "+(i+1))}))]}/></label>}
    </div>}
    {!active&&phase==="idle"&&<div className="mt-5 flex max-w-xl gap-3"><Input aria-label="下一场会议名称" placeholder="下一场会议名称（可选）" value={title} onChange={e=>setTitle(e.target.value)}/><Button className="shrink-0" onClick={()=>void begin()}>开始录音</Button></div>}
    {phase==="starting"&&<p className="mt-5 text-sm text-accent-2">正在打开麦克风…</p>}
    {phase==="recording"&&<p className="mt-2 text-xs text-gray-300">正在采集：{micLabel||"麦克风"}</p>}
    {phase==="recording"&&signal==="stalled"&&<p role="alert" className="mt-3 text-sm text-rec">暂时没收到新的录音分片。已保存的录音不会丢；请保持本页开启，检查麦克风和电脑是否休眠。</p>}
    {phase==="recording"&&signal==="quiet"&&<p role="status" className="mt-3 text-xs text-amber-300">麦克风暂未检测到声音。请说一句话，或确认扬声器没有静音。</p>}
    {phase==="recording"&&signal==="sound"&&<p className="mt-2 text-xs text-green-400">麦克风已收到音频信号</p>}
    {phase==="recording"&&<Button variant="rec" className="mt-5" onClick={()=>void stop(false)}>停止录音</Button>}
    {active&&phase==="idle"&&!resumable&&<Button className="mt-5" onClick={()=>focus(active.id)}>查看未结束的录音</Button>}
    {resumable&&<div className="mt-5 flex flex-wrap gap-2"><Button onClick={()=>void begin(active??undefined)} disabled={!active}>继续录一段</Button><Button variant="ghost" onClick={closeOrphan}>结束这场会议</Button></div>}
    <div className="mt-6 grid grid-cols-3 gap-2 rounded-xl bg-ink/65 p-3 text-xs text-gray-400 sm:gap-4">
      <div>录音<strong className="mt-1 block text-sm text-gray-200">{phase==="recording"?"采集中":d?.stopped?"已停止":active?"未确认结束":"未开始"}</strong></div>
      <div>音频保存<strong className="mt-1 block text-sm text-gray-200">{health&&(phase==="recording"||!d?.stopped)?(health.queuedChunks+" 片待传"):d?.tracks.length?(d.pendingAudio?"待补传":"已保存"):"—"}</strong></div>
      <div>原文<strong className="mt-1 block text-sm text-gray-200">{d?.lines.at(-1)?timecode(d.lines.at(-1)!.at):"—"}</strong></div>
    </div>
    {error&&<p className="mt-3 text-sm text-rec" role="alert">{error}</p>}
    {status&&<p className="mt-3 text-xs text-gray-400" role="status">{status}</p>}
   </Card>
   <Card className="!rounded-2xl !p-6"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-xl font-semibold">{d?.finalPass?.status==="ready"?"定稿原文":d?.finalPass?"会中草稿":"实时原文"}</h2><div className="flex flex-wrap gap-2">
     {!!d?.stopped&&!d.pendingAudio&&d.tracks.some(t=>t.ready&&t.uploaded>0)&&<Button variant="ghost" disabled={d.rebuild?.status==="running"} onClick={()=>void rebuildTranscript()}>从录音重新转写</Button>}
     {d?.previousVersion&&<Button variant="ghost" onClick={()=>void exportPrevious()}>导出上一版</Button>}
     {d?.asrError&&<Button variant="ghost" onClick={()=>void api(M+"/"+d.id+"/retry",{body:{}}).then(()=>refresh()).catch(e=>setError(errorText(e)))}>补转失败段</Button>}
     {!!d?.lines.length&&<Button variant="ghost" onClick={()=>download(d.title+"-逐字稿.txt",(d.interrupted?"【音频存在中断】\n":"")+d.lines.map(l=>timecode(l.at)+" "+l.text).join("\n"))}>导出原文</Button>}
   </div></div>
    {d?.interrupted&&<p className="mt-3 text-sm text-amber-300">录音曾中断；缺录区间不计为已有证据。</p>}
    {d?.asrError&&<p className="mt-3 text-sm text-rec">{d.asrError}</p>}
    {d?.finalPass?.status==="waiting_archive"&&<p className="mt-3 text-sm text-gray-400" role="status">会中草稿已保存。录音封存后，会自动用整场录音重转并定稿。</p>}
    {d?.finalPass?.status==="failed"&&!d.rebuild?.error&&<p className="mt-3 text-sm text-rec" role="alert">{d.finalPass.error}</p>}
    {d?.rebuild?.status==="running"&&<p className="mt-3 text-sm text-gray-400" role="status">正在用保存在本机的录音重转：{d.rebuild.processed} / {d.rebuild.total}。完整转写后才替换原文并重做总结。</p>}
    {d?.rebuild?.status==="failed"&&<p className="mt-3 text-sm text-rec" role="alert">{d.rebuild.error}</p>}
    <div ref={scroll} className="mt-4 max-h-[460px] overflow-y-auto rounded-xl border border-edge bg-ink/65 p-4">
     {!visibleLines?.length&&!d?.partial?.length?<p className=" py-5 text-center text-sm text-gray-400">{d&&!d.asrConfigured?"未配置 ASR。音频仍会保存，可稍后补转。":"会中原文按音频窗口逐段显示。"}</p>:visibleLines?.map(l=><div key={l.key} className="flex gap-3 border-b border-edge/50 py-2.5 last:border-0"><time className="shrink-0 font-mono text-xs leading-6 text-accent-2">{timecode(l.at)}</time><div className="min-w-0"><p className="whitespace-pre-wrap break-words text-sm leading-6">{l.text}</p></div></div>)}
     {d?.partial?.map(l=><div key={l.key} className="flex gap-3 py-2.5 text-gray-400"><time className="shrink-0 font-mono text-xs leading-6">{timecode(l.at)}</time><p className="text-sm leading-6">{l.text} <span className="text-xs">识别中</span></p></div>)}
     {d&&d.lines.length>180&&!showAll&&<button className="text-sm text-accent-2" onClick={()=>setShowAll(true)}>展开完整原文</button>}
    </div>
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
   </Card>
   <Card className="!rounded-2xl !p-6"><div className="flex items-center justify-between gap-3"><h2 className="text-xl font-semibold">会后总结</h2><span className="rounded-full bg-panel-2 px-3 py-1 text-xs text-gray-300">{summaryStage}</span></div>
    {d?.error&&<p className="mt-3 text-sm text-rec">{d.error}</p>}
    {waitingTranscript&&<p className="mt-3 text-sm text-gray-400" role="status">原文已处理 {transcriptFinalized} / {audioUploaded} 个已保存的音频分片。补齐后自动生成总结。</p>}
    {d?.summary&&<><MeetingSummary value={d.summary}/>{d.summaryState!=="ready"&&<p className="mt-1 text-xs text-gray-500">上面是之前生成的版本。</p>}</>}
    {d?<><label htmlFor="meeting-template" className="mt-5 block text-sm text-gray-300">本场总结模板 · 可直接写字</label>
     <textarea id="meeting-template" rows={4} className="mt-2 w-full rounded-lg border border-edge bg-ink/65 p-3 text-sm leading-6" value={template} onChange={e=>{setTemplateDirty(true);setTemplate(e.target.value);}}/>
     <div className="mt-3 flex flex-wrap gap-2"><Button onClick={()=>void saveTemplate()} disabled={!template.trim()||d.summaryState==="running"||(d.summaryState==="pending_remote"&&!templateDirty)}>{d.stopped&&!finalNotReady?"按此模板重新生成":"保存本场模板"}</Button>{d.summary&&<Button variant="ghost" onClick={()=>download(d.title+"-总结.md",d.summary!)}>导出总结</Button>}</div>
    </>:<p className="mt-3 text-sm text-gray-400">停录后，转写完成就自动生成总结。改模板不会重转音频。</p>}
   </Card>
  </div>
  <aside><Card className="!rounded-2xl"><h2 className="mb-4 text-sm font-semibold text-gray-300">我的会议</h2>
    <div className="space-y-2">{list.map(m=><button key={m.id} aria-current={selected===m.id?"page":undefined} disabled={!!live.current&&selected!==m.id} onClick={()=>focus(m.id)} className={"block w-full rounded-lg px-3 py-2.5 text-left text-sm transition "+(selected===m.id?"bg-panel-2 ring-1 ring-edge":"hover:bg-panel-2")}>
      <span className="block truncate font-medium">{m.title}</span><span className="mt-1 block text-xs text-gray-400">{new Date(m.started).toLocaleString("zh-CN",{hour12:false})} · {m.stopped?"已停录":"未结束"}</span></button>)}
     {!list.length&&<p className="text-sm text-gray-500">还没有会议。开始录音后会出现在这里。</p>}</div>
  </Card></aside>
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
