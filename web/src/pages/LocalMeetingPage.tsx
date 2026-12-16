import {HistoryDelete,clearMeetingCache,type HistoryTarget} from "../components/HistoryDelete";
import {readMeeting} from "../lib/meeting-reads";
import {PaneDividers} from "../components/PaneDividers";
import {PolishLine,useTopicMap} from "../components/TopicMap";
import {MeetingProgress,noteStep,type Recovery} from "../components/MeetingProgress";
import {useDisplay} from "../lib/listening-display";
import {PassageTools,HighlightMenu,locate,useHighlights,useReadAlong,useTabIndicator} from "../components/MeetingNavigator";
import {tr,language,setLanguage,useLanguage} from "../lib/listening-locale";
import { Fragment,useEffect,useLayoutEffect,useRef,useState,useCallback,type FormEvent } from "react";
import {Action,Glyph,Hints} from "../components/ListeningControls";
import { Link } from "react-router-dom";
import { api,ApiError,type User } from "../lib/api";
import { Button,Input,Select } from "../components/ui";
import { MicPreflight } from "../components/MicPreflight";
import { MeetingActions,type MeetingAction } from "../components/MeetingActions";
import { MeetingQuestions, InsightPreferences, type Prefs } from "../components/MeetingQuestions";

import { MeetingSummary,copyMeetingSummary,copyMeetingText } from "../components/MeetingSummary";
import { openMeetingCapture, type MeetingCapture } from "../lib/recorder/meeting-capture";
import { RecordingEngine } from "../lib/recorder/recorder";
import { scanRecoverable,resumeUploads } from "../lib/recorder/recovery";
import type { UploadHealth } from "../lib/recorder/upload-manager";

type Edition={
  title:string;abstract:string;overview:string;minutes:string;
  transcript:{at:number;n:number;topic:string;original?:boolean;text:string}[];
  chapters:{at:number;title:string;summary:string}[];
};
const modes={overview:"概要",chapters:"章节摘要",minutes:"详细纪要",clean:"逐字稿",transcript:"原始转写"} as const;
type Mode=keyof typeof modes;
const editionTabs=Object.keys(modes) as Mode[];
const defaultName=(name:string)=>/^会议 20\d\d[\/-]/.test(name);
function shortDate(at:number){
 const date=new Date(at);
 return date.toLocaleDateString(language(),{year:date.getFullYear()!==new Date().getFullYear()?"numeric":undefined,month:"short",day:"numeric"});
}
function dayLabel(at:number,today:Date){
 const date=new Date(at);
 if(date.toDateString()===today.toDateString())return tr("今天");
 const yesterday=new Date(today);
 yesterday.setDate(today.getDate()-1);
 return date.toDateString()===yesterday.toDateString()?tr("昨天"):shortDate(at);
}
function HistoryLabel({item,recording}:{item:Entry;recording:boolean}){
 const date=new Date(item.started);
 const hour=date.toLocaleTimeString(language(),{hour:"2-digit",minute:"2-digit",hour12:false});

 const title=defaultName(item.title)?(item.stopped?tr("会议记录"):recording?tr("实时转写"):tr("正在记录")):item.title;
 return <>
  <time dateTime={date.toISOString()}>{hour}</time>
  <span className="lt-length">{item.stopped?Math.max(1,Math.round((item.stopped-item.started)/60000))+(" "+tr("分钟")):recording?tr("录音中"):tr("未结束")}</span>
  <strong>{title}</strong>
  <span className="lt-abstract">{item.abstract||(item.stage==="failed"?tr("纪要暂未生成"):item.stopped?(item.stage==="ready"?tr("查看会议记录"):tr("正在整理会议内容…")):tr("实时转写中"))}</span>
 </>;
}
function editionText(edition:Edition,mode:Mode){
 switch(mode){
   case "overview":return edition.overview;
   case "minutes":return edition.minutes;
   case "chapters":return edition.chapters.map(c=>"## "+timecode(c.at)+"　"+c.title+"\n\n"+c.summary).join("\n\n");
   case "clean":return edition.transcript.map((p,i)=>(p.topic!==edition.transcript[i-1]?.topic?"## "+p.topic+"\n\n":"")+timecode(p.at)+"　"+(p.original?(tr("[未整理]")+" "):"")+p.text).join("\n\n");
   default:return "";
 }
}
type Entry={id:string;abstract?:string;title:string;started:number;stopped:number|null;stage:string;interrupted:number};
type Line={key:string;at:number;text:string};
type Track={id:string;at:number;ready:boolean;uploaded:number;finalized?:number;expected:number|null;seconds:number};
type Detail={id:string;edition?:Edition;writing?:string;abstract?:string;title:string;started:number;stopped:number|null;interrupted:boolean;template:string;summary:string|null;summaryState:string;error:string|null;asrConfigured:boolean;summaryConfigured:boolean;lines:Line[];lineCursor?:number;lineDelta?:boolean;lineRevision?:string;rebuild?:{status:"running"|"ready"|"failed";processed:number;total:number;error?:string|null};previousVersion?:string;finalPass?:{status:"draft"|"waiting_archive"|"running"|"ready"|"failed";error?:string|null};archive?:{status:"queued"|"sealing"|"ready"|"failed";error?:string|null};partial?:Line[];tracks:Track[];pendingAudio:number;autoRetry?:boolean;asrError?:string};
// 最小配置预设：阿里云百炼公开接口，用户只需填一把 DashScope API Key。
const BAILIAN_PRESET={asrKind:"bailian-stream" as const,asrUrl:"https://dashscope.aliyuncs.com/api-ws/v1/inference",asrModel:"qwen-audio-3.1-asr-flash-streaming",language:"zh",summaryKind:"chat" as const,summaryUrl:"https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",summaryModel:"qwen-plus"};
type Settings={asrMode?:"local"|"cloud";asrKind?:"multipart"|"bailian-audio"|"bailian-stream";summaryKind?:"assistant"|"chat"|"bailian-app"|"bailian-managed";asrUrl?:string;asrModel?:string;language?:string;summaryUrl?:string;summaryModel?:string;template?:string;hasAsrKey?:boolean;hasSummaryKey?:boolean};
type Start={id:string;sessionId:string;token:string;started:number;serverNow:number};
type Live={id:string;engine:RecordingEngine;capture:MeetingCapture;release:()=>void;started:number;stopping:boolean;lastAudioAt:number;captureGap:boolean};
const M="/api/local/meetings";
const STOP_PENDING="tributary-solo-stop-v1";
const HOUR_LIMIT=4*3600000;
const timecode=(ms:number)=>new Date(Math.max(0,ms)).toISOString().slice(11,19);
const errorText=(e:unknown)=>e instanceof Error?e.message:tr("操作失败，请重试。");
function download(name:string,text:string){
 const url=URL.createObjectURL(new Blob([text],{type:"text/plain;charset=utf-8"}));
 const a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);
}
async function acquire():Promise<()=>void>{
 if(!navigator.locks)throw new Error(tr("请用桌面 Chrome 或 Edge 打开"));
 return new Promise((resolve,reject)=>{
  navigator.locks.request("tributary-microphone", {ifAvailable:true}, lock=>{
    if(!lock){reject(new Error(tr("另一个标签页正在录音")));return;}
    return new Promise<void>(done=>resolve(done));
  }).catch(reject);
 });
}
function highlight(text:string,term:string){
 const q=term.trim().toLocaleLowerCase();if(!q)return text;
 const value=text.toLocaleLowerCase();
 const parts=[];let cursor=0;
 for(let j=value.indexOf(q);j>=0;j=value.indexOf(q,cursor)){
   parts.push(text.slice(cursor,j),<mark key={j}>{text.slice(j,j+q.length)}</mark>);
   cursor=j+q.length;
 }
 return [...parts,text.slice(cursor)];
}
export function LocalMeetingPage({user,onLogout}:{user:User;onLogout:()=>void}){
 const locale=useLanguage();
 const display=useDisplay();
 const [list,setList]=useState<Entry[]>([]);
 const resumeKey="lingting.resume.v1."+user.id;
 const [resume]=useState<{id?:string;mode?:Mode}>(()=>{try{
   const r=JSON.parse(localStorage.getItem(resumeKey)||"{}");
   return r&&typeof r.id==="string"&&Object.hasOwn(modes,r.mode)?r:{};
 }catch{return {}}});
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
  const settingsForm=useRef<HTMLFormElement>(null);
  const editingSettings=!!settings;
  useEffect(()=>{
    const dialog=settingsForm.current?.closest("dialog");
    if(!dialog)return;
    dialog.showModal();
    return ()=>dialog.close();
  },[editingSettings]);
  // 预设既更新下拉框（受控），也同步写入地址/模型输入框（非受控）。
  function applyPreset(){
    if(!settings)return;
    const {asrKind,asrUrl,asrModel,language}=BAILIAN_PRESET;
    setSettings({...settings,...(settings.summaryKind==="assistant"?{asrKind,asrUrl,asrModel,language}:BAILIAN_PRESET)});
    const form=settingsForm.current;if(!form)return;
    for(const k of ["asrUrl","asrModel","language","summaryUrl","summaryModel"] as const){const el=form.elements.namedItem(k) as HTMLInputElement|null;if(el)el.value=BAILIAN_PRESET[k]??"";}
  }
 const [settingsError,setSettingsError]=useState("");
 const [showAll,setShowAll]=useState(false);
 const [showTemplate,setShowTemplate]=useState(false);
 const [showName,setShowName]=useState(false);
 const historyPreference="listen-history-v2";
 const narrowQuery="(max-width: 760px)";
 const isNarrow=()=>window.matchMedia(narrowQuery).matches;
 const [narrow,setNarrow]=useState(isNarrow);
 const [showHistory,setShowHistory]=useState(()=>window.location.hash==="#recordings"||(!isNarrow()&&localStorage.getItem(historyPreference)!=="closed"));
 const [assistantEnabled,setAssistantEnabled]=useState<boolean|null>(null);
 const sidePreference="lingting.assistant.v1";
 const defaultPanel=()=>matchMedia("(min-width:800px)").matches&&localStorage.getItem(sidePreference)!=="closed";
 const [assistant,setAssistant]=useState(defaultPanel);
 const toggleAssistant=useCallback((open:boolean)=>{
   setAssistant(open);
   if(matchMedia("(min-width:800px)").matches)localStorage.setItem(sidePreference,open?"open":"closed");
 },[]);
 const [recovering,setRecovering]=useState<string|null>(null);
 const [watchNotes,setWatchNotes]=useState<string|null>(null);
 const [finishing,setFinishing]=useState<string|null>(null);
 const [quote,setQuote]=useState<{id:string;text:string}>();
 const [prefs,setPrefs]=useState<Prefs|null>(null);
 const [editPrefs,setEditPrefs]=useState(false);
 const [rename,setRename]=useState<string|null>(null);
 const menu=useRef<HTMLDetailsElement>(null);
 const [settingsOffline,setSettingsOffline]=useState(false);
 const [settingsRetry,retrySettings]=useState(0);
 useEffect(()=>readMeeting<Settings>("/api/local/settings",x=>{
   setSettingsOffline(false);setAssistantEnabled(x.summaryKind==="assistant");setAsrMode(x.asrMode??"cloud");
   if(x.summaryKind!=="assistant"&&!x.asrUrl&&!x.summaryUrl)setSettings(prev=>prev??{...x,...BAILIAN_PRESET});
 },()=>setSettingsOffline(true)),[settingsRetry]);
 useEffect(()=>{
   if(!assistantEnabled)return;
   return readMeeting<Prefs>("/api/local/insight-settings",value=>{
     setPrefs(value);setSettingsOffline(false);
   },()=>setSettingsOffline(true));
 },[assistantEnabled,settingsRetry]);
 useEffect(()=>{
   const close=(e:Event)=>{if(menu.current&&!menu.current.contains(e.target as Node))menu.current.open=false;};
   const keys=(e:KeyboardEvent)=>{if(e.key==="Escape"&&menu.current)menu.current.open=false;};
   document.addEventListener("pointerdown",close);document.addEventListener("keydown",keys);
   return ()=>{document.removeEventListener("pointerdown",close);document.removeEventListener("keydown",keys);};
 },[]);
 useEffect(()=>{setRename(null);},[selected]);
 const [actionNotice,setActionNotice]=useState("");
 const actionTimer=useRef<number|undefined>(undefined);
 const paper=useRef<HTMLDivElement>(null);
 const [showAudio,setShowAudio]=useState(false);
 const player=useRef<HTMLAudioElement>(null);
 const [finding,setFinding]=useState(false);
 const [term,setTerm]=useState("");
 const [hit,setHit]=useState(0);
 const findField=useRef<HTMLInputElement>(null);
 const [reading,setReading]=useState(false);
 const [returnMode,setReturnMode]=useState<Mode|null>(null);
 const [loaded,setLoaded]=useState(false);
 const [offline,setOffline]=useState(false);
 const [liveHistory,setLiveHistory]=useState(false);
 const [compactDesk,setCompactDesk]=useState(()=>matchMedia("(max-width:1199px)").matches);
 useEffect(()=>{
   const media=matchMedia("(max-width:1199px)");
   const wide=matchMedia("(min-width:800px)");
   const update=()=>setCompactDesk(media.matches);
   const layout=()=>setAssistant(wide.matches&&defaultPanel());
   media.addEventListener("change",update);wide.addEventListener("change",layout);
   return ()=>{media.removeEventListener("change",update);wide.removeEventListener("change",layout);};
 },[]);
 const saving=phase==="stopping"||!!(finishing&&finishing===selected&&detail?.id===finishing&&!detail.stopped&&phase==="idle");
 const starting=phase==="starting";
 const historyVisible=!(assistant&&compactDesk&&prefs&&selected)&&(saving?false:phase==="recording"?liveHistory:showHistory&&!reading);
 useEffect(()=>{
   if(finishing&&(detail?.id!==finishing||detail.stopped||phase==="recording"))setFinishing(null);
   if(!finishing||phase!=="idle")return;
   const timer=setTimeout(()=>setFinishing(null),12000);
   return ()=>clearTimeout(timer);
 },[finishing,detail?.id,detail?.stopped,phase]);
 useEffect(()=>{if(phase!=="recording")setLiveHistory(false)},[phase]);
 const drafts=useRef(new Map<string,string>());
 const lastMode=useRef(new Map<string,Mode>());
 useEffect(()=>()=>window.clearTimeout(actionTimer.current),[]);
 function notifyAction(message:string){
   window.clearTimeout(actionTimer.current);setActionNotice(message);
   actionTimer.current=window.setTimeout(()=>setActionNotice(""),3000);
 }
 const [historyTarget,setHistoryTarget]=useState<HistoryTarget|null>(null);
 const closeHistoryMenu=useCallback(()=>setHistoryTarget(null),[]);
 const deleted=useRef(new Set<string>());
 const [query,setQuery]=useState("");
 const [search,setSearch]=useState<{key:string;items:Entry[];more:boolean;fallback:boolean}|null>(null);
 const [searchError,setSearchError]=useState("");
 const [choice,setChoice]=useState<{id:string;mode:Mode}|null>(null);
 const pinned=useRef(true);
 const [followLatest,setFollowLatest]=useState(true);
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
   if(show&&compactDesk)setAssistant(false);
   setReading(false);
   if(phase==="recording")setLiveHistory(show);else setShowHistory(show);
   if(!narrow&&phase!=="recording")localStorage.setItem(historyPreference,show?"open":"closed");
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
       if(!r.ok)throw new Error(tr("搜索暂不可用"));
       const data=await r.json() as {meetings:Entry[];matchedQuery?:string;hasMore?:boolean};
       if(abort.signal.aborted)return;
       data.meetings=data.meetings.filter(m=>!deleted.current.has(m.id));
       if(data.matchedQuery===key)setSearch({key,items:data.meetings,more:!!data.hasMore,fallback:false});
       else setSearch({key,items:data.meetings.filter(m=>(m.title+" "+new Date(m.started).toLocaleString("zh-CN",{hour12:false})).toLowerCase().includes(key.toLowerCase())),more:false,fallback:true});
     }catch(e){if(!abort.signal.aborted)setSearchError(errorText(e));}
   },190);
   return ()=>{clearTimeout(timer);abort.abort();};
 },[query]);
 useEffect(()=>{
   setQuote(undefined);setShowTemplate(false);setShowAudio(false);setReturnMode(null);setActionNotice("");
   setFinding(false);setHit(0);setTerm("");
   setChoice(selected?{id:selected,mode:lastMode.current.get(selected)??(resume.id===selected?resume.mode:undefined)??"overview"}:null);
 },[selected]);
 function searchMeetings(){
   setReading(false);if(phase==="recording")setLiveHistory(true);else setShowHistory(true);if(compactDesk)setAssistant(false);
   requestAnimationFrame(()=>{searchField.current?.focus();searchField.current?.select();});
 }
 useEffect(()=>{
   function shortcuts(e:KeyboardEvent){
     if(e.defaultPrevented||e.isComposing||document.querySelector('dialog[open],.lt-templates'))return;
     const editing=(e.target as HTMLElement)?.matches?.('input,textarea,[contenteditable=true]');
     if((!editing&&e.key==="/"&&!e.ctrlKey&&!e.metaKey)||((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k")){
       e.preventDefault();searchMeetings();return;
     }
     if(e.key==="Escape"&&!editing){
       if(narrow&&historyVisible)toggleHistory(false,true);
       else if(!assistant&&reading){setReading(false);setAssistant(defaultPanel());}
     }
   }
   document.addEventListener("keydown",shortcuts);
   return ()=>document.removeEventListener("keydown",shortcuts);
 },[narrow,historyVisible,assistant,phase,compactDesk,reading]);
 const live=useRef<Live|null>(null), selection=useRef<string|null>(null), recovered=useRef(new Set<string>());
 const transcriptCursor=useRef<{id:string;seq:number;rev:string;fullAt:number}|null>(null);
 const refreshQueued=useRef(false),updating=useRef(false), stopBusy=useRef(false);
 useEffect(()=>{
   const md=navigator.mediaDevices;
   if(!md?.enumerateDevices)return;
   let alive=true;
   const scan=()=>void md.enumerateDevices().then(rows=>{if(alive)setDevices(rows.filter(d=>d.kind==="audioinput"&&d.deviceId&&d.deviceId!=="default"));}).catch(()=>undefined);
   scan();md.addEventListener("devicechange",scan);
   return ()=>{alive=false;md.removeEventListener("devicechange",scan);};
 },[phase]);
 const refresh=async (liveOnly=false, allowDelta=liveOnly)=>{
  if(updating.current){refreshQueued.current=true;return;}updating.current=true;const startedSelection=selection.current;
  try{
   let id=selection.current;
   if(!liveOnly||!id){
     const l=await api<{meetings:Entry[]}>(M,{timeout:6000});
     l.meetings=l.meetings.filter(m=>!deleted.current.has(m.id));
     setList(l.meetings);
     id=selection.current || l.meetings.find(m=>!m.stopped)?.id || l.meetings.find(m=>m.id===resume.id)?.id || l.meetings[0]?.id || null;
     if(!id){setLoaded(true);setOffline(false);return;}
     if(!selection.current){selection.current=id;setSelected(id);}
   }
   const cursor=transcriptCursor.current;
   const incremental=allowDelta&&cursor?.id===id&&Date.now()-cursor.fullAt<20000;
   const d=await api<Detail>(M+"/"+id+(incremental?"?after="+cursor.seq+"&rev="+encodeURIComponent(cursor.rev):""),{timeout:6000});
   if(selection.current!==id)return;
   setLoaded(true);setOffline(false);
   transcriptCursor.current=typeof d.lineCursor==="number"?{id,seq:d.lineCursor,rev:d.lineRevision??"",fullAt:d.lineDelta&&cursor?cursor.fullAt:Date.now()}:null;
   setDetail(prev=>{
     if(!d.lineDelta||!prev||prev.id!==id)return d;
     if(!d.lines.length)return {...d,lines:prev.lines};
     const merged=new Map(prev.lines.map(l=>[l.key,l]));
     d.lines.forEach(l=>merged.set(l.key,l));
     return {...d,lines:[...merged.values()].sort((a,b)=>a.at-b.at||a.key.localeCompare(b.key))};
   });
  }catch(error){
    if(error instanceof ApiError&&error.status===404&&startedSelection&&startedSelection===selection.current&&!live.current){
      // A different tab may have deleted this meeting during a refresh.
      deleted.current.add(startedSelection);
      selection.current=null;transcriptCursor.current=null;setDetail(null);setSelected(null);
      setList(rows=>rows.filter(m=>m.id!==startedSelection));
      setSearch(prev=>prev?{...prev,items:prev.items.filter(m=>m.id!==startedSelection)}:prev);
      setHistoryTarget(prev=>prev?.item.id===startedSelection?null:prev);
    }else if(startedSelection===selection.current)setOffline(true);
  }
  finally{
    updating.current=false;
    const again=refreshQueued.current;refreshQueued.current=false;
    if(startedSelection!==selection.current||again)void refresh(again&&startedSelection===selection.current&&!!selection.current);
  }
 };
 const syncStop=async ()=>{
   const stored=localStorage.getItem(STOP_PENDING);
   if(!stored||stopBusy.current)return;
   stopBusy.current=true;
   try{
     const item=JSON.parse(stored) as {id:string;interrupted:boolean};
     await api(M+"/"+item.id+"/stop",{timeout:12000,body:{interrupted:item.interrupted}});
     if(localStorage.getItem(STOP_PENDING)===stored)localStorage.removeItem(STOP_PENDING);
     setStatus(tr("录制已结束，继续等待保存回执和原文。"));
     void refresh();
   }catch{setStatus(tr("已停止录音；结束确认会在服务恢复后补交。"));}
   finally{stopBusy.current=false;}
 };
 // The mount/online recovery scan briefly takes the same lock as Record.
 // Share its completion so an immediate click does not look like a second tab.
 const localScan=useRef<Promise<void>|null>(null);
 const recover=async()=>{
   if(live.current||localScan.current)return;
   const run=async()=>{
     for(const item of await scanRecoverable(true)){
       if(recovered.current.has(item.meta.localId))continue;
       recovered.current.add(item.meta.localId);
       setStatus(tr("正在接着上传关闭页面前已保存的录音。"));
       const launch=()=>new Promise<void>(done=>{
         resumeUploads([item],(_id,h)=>{setHealth(h);if(h.state==="failed"){
           setError(tr("补传未通过校验，已保留本地音频。"));done();
         }},()=>{
           recovered.current.delete(item.meta.localId);setStatus(tr("上次保存在本机的分片已补传。"));void refresh();done();
         });
       });
       void navigator.locks.request("tributary-recovery:"+item.meta.localId,{ifAvailable:true},async lock=>{
         if(lock)await launch();else recovered.current.delete(item.meta.localId);
       }).catch(()=>recovered.current.delete(item.meta.localId));
     }
   };
   try{
     if(!navigator.locks)return;
     localScan.current=navigator.locks.request("tributary-microphone",{ifAvailable:true},async l=>{if(l)await run();}).then(()=>{});
     await localScan.current;
   }catch(e){setError(errorText(e));}
   finally{localScan.current=null;}
 };
 useEffect(()=>{
   void refresh();void recover();void syncStop();
   const timer=setInterval(()=>{
     if(!live.current)void refresh(false,true);
     void syncStop();
   },3000);
   const online=()=>{void syncStop();void recover();void refresh();};
   const unload=(event:BeforeUnloadEvent)=>{if(live.current){event.preventDefault();}};
   window.addEventListener("online",online);window.addEventListener("beforeunload",unload);
   return ()=>{clearInterval(timer);window.removeEventListener("online",online);window.removeEventListener("beforeunload",unload);};
 },[]);
 useEffect(()=>{if(detail?.id===selected&&!templateDirty)setTemplate(detail.template);},[detail?.id,detail?.template,selected,templateDirty]);
 useEffect(()=>{
   if(phase!=="recording")return;
   let source:EventSource|undefined,connected=false;
   const sync=()=>void refresh(true);
   if(selected&&typeof EventSource!=="undefined"){
     source=new EventSource(M+"/"+selected+"/events");
     source.onmessage=()=>{connected=true;sync();};
     source.onerror=()=>{connected=false;};
   }
   const resume=()=>{if(!document.hidden)sync();};
   document.addEventListener("visibilitychange",resume);
   let last=0;
   const painted=setInterval(()=>{
     if(!connected||Date.now()-last>=3000){sync();last=Date.now();}
   },850);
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
   return ()=>{source?.close();document.removeEventListener("visibilitychange",resume);clearInterval(timer);clearInterval(painted);};
 },[phase,selected]);
 function focus(id:string){
   if(deleted.current.has(id)||(live.current&&live.current.id!==id))return;
   setError("");setStatus("");
   selection.current=id;transcriptCursor.current=null;setSelected(id);setDetail(null);setTemplateDirty(false);setShowAll(false);void refresh();
 }
 function pausePlayback(){
   pane.current?.closest(".ears-current")?.querySelectorAll("audio").forEach(el=>el.pause());
 }
 async function begin(existing?:Entry){
  if(live.current||phase!=="idle"||saving)return;
  pausePlayback();
  if(localStorage.getItem(STOP_PENDING)){setError(tr("上次停录还未收到服务确认，请等网络恢复。"));return;}
  setPhase("starting");setError("");setHealth(null);setStatus("");setSignal("checking");quietFrames.current=0;setMicLabel("");
  let capture:MeetingCapture|undefined, release:(()=>void)|undefined, id:string|undefined;
  try{
   const scan=localScan.current;
   if(scan){
     const ready=await Promise.race([scan.then(()=>true,()=>true),new Promise<false>(done=>setTimeout(()=>done(false),1500))]);
     if(!ready)throw Error(tr("正在检查上次录音，请稍后再试。"));
   }
   release=await acquire();
   const quota=await navigator.storage?.estimate?.();
   if(quota?.quota&&quota.quota-(quota.usage||0)<520e6)throw new Error(tr("浏览器可用空间不足，暂不开始长录。"));
   void navigator.storage?.persist?.().catch(()=>false);
   capture=await openMeetingCapture(mic);
   setMicLabel(capture.micLabel);
   if(existing&&Date.now()-existing.started>=HOUR_LIMIT)throw new Error(tr("这场会议已超过 4 小时，请结束并新建一场。"));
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
   if(!engine.isRecording||!capture.alive())throw new Error(tr("麦克风未进入录音状态"));
   for(const t of capture.stream.getAudioTracks())t.addEventListener("ended",checkSource,{once:true});
   setElapsed(0);setPhase("recording");setStatus(tr("录音保存在本机，网络中断时会等待补传。"));void refresh();
  }catch(e){
   if(live.current&&live.current.id===id) await stop(true);
   else {capture?.close();release?.();setPhase("idle");}
   setError(errorText(e));
  }
 }
 function checkSource(){
   const r=live.current;
   if(!r||r.stopping||r.capture.alive())return;
   setError(tr("麦克风已断开，已采集的录音会保留。"));void stop(true);
 }
 async function stop(interrupted:boolean){
   const r=live.current;if(!r||r.stopping)return;
   interrupted=interrupted||r.captureGap||(Date.now()-r.lastAudioAt>4500);
   r.stopping=true;setPhase("stopping");
   r.engine.stopAll();r.capture.close();
   live.current=null;r.release();setFinishing(r.id);setPhase("idle");
   localStorage.setItem(STOP_PENDING,JSON.stringify({id:r.id,interrupted}));
   setStatus(interrupted?tr("录音已中断，未采到的时间不会补成静音。"):tr("录音已停止，正在等最后一片保存。"));
   await syncStop();void refresh();
 }
 function closeOrphan(){
   if(!selected)return;
   localStorage.setItem(STOP_PENDING,JSON.stringify({id:selected,interrupted:true}));
   void syncStop();void recover();
 }
 async function saveTemplate(){
    if(!detail||!template.trim())return;
    try{await api(M+"/"+detail.id+"/summary",{body:{template}});setTemplateDirty(false);setStatus(detail.stopped?tr("已安排重新生成，原文不变。"):tr("已保存本场模板；停止并转写后自动生成。"));await refresh();}
    catch(e){setError(errorText(e));}
 }
 async function changeAsr(){
   if(!asrMode||switchingAsr)return;
   const next=asrMode==="local"?"cloud":"local";
   if(next==="cloud"&&!window.confirm(tr("切到云端转写？尚未定稿的音频和之后的新音频会发给已配置的云端 ASR。已定稿原文不会重转。")))return;
   setSwitchingAsr(true);setError("");
   try{
     await api("/api/local/settings",{body:{asrMode:next}});
     setAsrMode(next);setStatus(next==="local"?tr("已切到本地转写，不自动回退到云端。"):tr("已切到云端转写。"));
     await refresh();
   }catch(e){setError(errorText(e));}finally{setSwitchingAsr(false);}
 }
  async function openSettings(){
   try{setSettingsError("");const s=await api<Settings>("/api/local/settings");setSettings(s.summaryKind==="assistant"||s.asrUrl||s.summaryUrl?s:{...s,...BAILIAN_PRESET});}
   catch(e){setError(errorText(e));}
 }
 async function saveSettings(e:FormEvent<HTMLFormElement>){
   e.preventDefault();setSettingsError("");
   const fd=new FormData(e.currentTarget);
   if(settings?.summaryKind==="assistant"&&!e.currentTarget.querySelector("details[data-edit]")){
     for(const k of [...fd.keys()])if(k!=="template")fd.delete(k);
   }
   const data=Object.fromEntries([...fd].filter(([key,value])=>!["asrKey","summaryKey","bailianKey"].includes(key)||!!value));
   // 一把百炼 Key 同时用于 ASR 与总结；单独填写的 Key 优先。
   const shared=fd.get("bailianKey");
   if(shared){if(!data.asrKey)data.asrKey=shared as string;if(!data.summaryKey)data.summaryKey=shared as string;}
   delete data.bailianKey;
   for(const [clear,key] of [["clearAsr","asrKey"],["clearSummary","summaryKey"]]){if(fd.has(clear))data[key]="";delete data[clear];}
   try{await api("/api/local/settings",{body:data});setSettings(null);notifyAction(tr("设置已保存"));void refresh();}
   catch(e){setSettingsError(errorText(e));}
 }
 async function rebuildTranscript(){
   if(!detail?.stopped||detail.pendingAudio||detail.rebuild?.status==="running")return;
   if(!window.confirm(tr("用本机保存的录音重新转写？音频不上传给转写服务。新原文完整后才切换并按当前模板重新总结，旧版本会保留。")))return;
   try{
    await api(M+"/"+detail.id+"/rebuild",{body:{}});
    setStatus(tr("已安排从保存的录音重新转写，当前原文和总结暂不变。"));
    await refresh();
   }catch(e){setError(errorText(e));}
 }
 async function exportPrevious(){
   if(!detail?.previousVersion)return;
   try{
    const v=await api<{lines:{at:number;text:string}[];summary:string|null}>(M+"/"+detail.id+"/previous/"+detail.previousVersion);
    download(detail.title+tr("-上一版.md"), (tr("# 原文")+"\n")+v.lines.map(l=>timecode(l.at)+" "+l.text).join("\n")+(v.summary?("\n\n"+tr("# 会后总结")+"\n")+v.summary:""));
   }catch(e){setError(errorText(e));}
 }
 const d=detail?.id===selected?detail:null, active=list.find(m=>m.stopped===null);
 const map=useTopicMap(prefs?d?.id:undefined,!!d&&!d.stopped,!!prefs?.enabled);
 const [polish,setPolish]=useState<{id:string;line:Line}|null>(null);
 useEffect(()=>setPolish(null),[selected]);
 const resumable=!!d&&!d.stopped&&phase==="idle"&&!saving;
 const audioUploaded=d?.tracks.reduce((n,t)=>n+t.uploaded,0)??0;
 const transcriptFinalized=d?.tracks.reduce((n,t)=>n+(t.finalized??0),0)??0;
 const waitingTranscript=!!d?.stopped&&audioUploaded>transcriptFinalized&&!d.pendingAudio&&d.asrConfigured;
 const finalNotReady=!!d?.finalPass&&d.finalPass.status!=="ready";
 const progress=d?.stopped?noteStep(d,waitingTranscript):null;
 async function recoverNotes(action:Recovery){
   if(!d||recovering)return;
   setRecovering(d.id);setError("");
   try{
     if(action==="settings")return await openSettings();
     if(action==="transcribe")return await rebuildTranscript();
     if(action==="retry"&&!d.template.trim()){setShowTemplate(true);return;}
     const route=action==="retry"?"summary":action==="archive"?"archive/retry":"retry";
     await api(M+"/"+d.id+"/"+route,{body:action==="retry"?{template:d.template}:{}});
     await refresh();
   }catch(e){if(selection.current===d.id)setError(errorText(e));}
   finally{setRecovering(null);}
 }
 const visibleLines=showAll||d?.stopped?d?.lines:d?.lines.slice(-180);
 const activeCapture=phase!=="idle"||saving;
 const edition=d?.edition;
 const limited=edition?.transcript.filter(p=>p.original).length??0;
 const available:Mode[]=d?.stopped?(edition?editionTabs:["minutes","transcript"]):["transcript"];
 const mode=choice&&choice.id===d?.id&&available.includes(choice.mode)?choice.mode:available[0];
 const tab=mode==="transcript"?"transcript":"summary";
 useEffect(()=>{
   if(!d||d.id!==selected||choice?.id!==selected)return;
   try{localStorage.setItem(resumeKey,JSON.stringify({id:d.id,mode:d.stopped?mode:"overview"}))}catch{}
 },[selected,d?.id,d?.stopped,mode,choice?.id,resumeKey]);
 const notesMode=edition?"overview":"minutes";
 useEffect(()=>{
   if(!d?.stopped||tab==="summary")setWatchNotes(null);
   else if(progress)setWatchNotes(d.id);
 },[d?.id,d?.stopped,tab,!!progress]);
 useEffect(()=>{
   if(phase==="recording"){
     setReading(false);setQuery("");setAssistant(defaultPanel());
     if(narrow)setShowHistory(false);
   }
 },[phase]);

 const matches=finding&&term.trim()?d?.lines.filter(l=>l.text.toLocaleLowerCase().includes(term.trim().toLocaleLowerCase()))??[]:[];
 const hitKey=matches[hit]?.key;
 function findRaw(){
   if(mode!=="transcript")setReturnMode(mode);
   if(showAudio)sync.stop();
   chooseTab("transcript",true);setShowAll(true);setFinding(true);
   if(!term){setTerm(query.trim());setHit(0);}
   requestAnimationFrame(()=>{findField.current?.focus();findField.current?.select();});
 }
 function moveHit(direction:number){
   if(matches.length)setHit(n=>(n+direction+matches.length)%matches.length);
 }
 useLayoutEffect(()=>{
   if(finding&&hitKey)pane.current?.querySelector("[data-match=true]")?.scrollIntoView({block:"center"});
 },[hitKey,finding,mode,term]);
 useEffect(()=>{
   function find(e:KeyboardEvent){
     if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="f"&&d?.stopped&&!document.querySelector("dialog[open],.lt-templates")&&
       !(e.target as HTMLElement)?.matches?.("textarea,input,[contenteditable=true]")){
        e.preventDefault();findRaw();
     }
   }
   document.addEventListener("keydown",find);return ()=>document.removeEventListener("keydown",find);
 },[mode,d?.id,d?.stopped,term,query]);
 const marks=useHighlights(user.id,d?.id,d?.lines,notifyAction);
 const compactPlayer=d?.archive?.status==="ready"&&!d.interrupted&&d.tracks.length===1;
 const sync=useReadAlong(player,pane,d?.id,mode,!!compactPlayer&&showAudio,d?.tracks[0]?.at??0,d?.lines.length??0);
 const tabBar=useTabIndicator(mode,locale+available.length,!!d&&phase!=="recording");
 function currentCue(){
   if(!d)return;
   const audio=player.current;
   if(!audio)return !d.stopped?d.lines.at(-1)?.at:undefined;
   const at=audio.currentTime*1000+(d.tracks[0]?.at??0);
   for(let i=d.lines.length-1;i>=0;i--)if(d.lines[i].at<=at)return d.lines[i].at;
 }
 useEffect(()=>{
   const key=(e:KeyboardEvent)=>{
     if(e.defaultPrevented||e.repeat||e.isComposing||e.metaKey||e.altKey||e.ctrlKey||e.shiftKey||e.key.toLowerCase()!=="m"||
       (e.target as HTMLElement)?.closest("input,textarea,select,audio,[contenteditable=true],[role=menu]")||
       document.querySelector("dialog[open],.lt-templates,details[open]"))return;
     const at=currentCue();if(at===undefined)return;
     e.preventDefault();marks.toggle(at);
   };
   document.addEventListener("keydown",key);return ()=>document.removeEventListener("keydown",key);
 },[d,marks]);
 function listen(at:number){
   if(!compactPlayer||activeCapture)return;
   setShowAudio(true);sync.resume();
   requestAnimationFrame(()=>{
     const audio=player.current;if(!audio||!d)return;
     audio.currentTime=Math.max(0,(at-d.tracks[0].at)/1000);
     void audio.play().catch(()=>notifyAction(tr("请在播放器中点击播放")));
   });
 }
 const currentBody=edition?editionText(edition,mode):d?.summary;
 const label=(v:Mode)=>!d?.stopped?tr("实时原文"):!edition&&v==="minutes"?tr("会后总结"):tr(modes[v]);
 const scrollKey=(d?.id??"empty")+":"+mode;
 function openChapter(index:number){
   if(showAudio)sync.stop();
   chooseTab("chapters");
   requestAnimationFrame(()=>{
     const chapter=pane.current?.querySelectorAll<HTMLElement>(".lt-chapters article")[index];
     if(chapter)locate(chapter);
   });
 }
 const searched=search?.key===query.trim()?search:null;
 const today=new Date();
 const historyItems=query.trim()?searched?.items??[]:list;
 function removedMeeting(id:string,pending:boolean){
   closeHistoryMenu();
   deleted.current.add(id);lastMode.current.delete(id);
   setList(prev=>prev.filter(m=>m.id!==id));
   setSearch(prev=>prev?{...prev,items:prev.items.filter(m=>m.id!==id)}:prev);
   if(selection.current===id){
     pausePlayback();setPolish(null);
     const index=historyItems.findIndex(m=>m.id===id);
     const next=historyItems[index+1]??historyItems[index-1]??list.find(m=>m.id!==id);
     if(next)focus(next.id);
     else{
       selection.current=null;transcriptCursor.current=null;
       setSelected(null);setDetail(null);setTemplateDirty(false);setShowAll(false);
       setError("");setStatus("");setQuery("");void refresh();
     }
   }else void refresh();
   void clearMeetingCache(user.id,id).then(()=>{
     notifyAction(pending?tr("会议已删除，部分录音文件将在后台重试清理。"):tr("会议已删除"));
   }).catch(()=>notifyAction(tr("会议已删除，浏览器缓存未能全部清理。")));
 }
 const transcriptText=()=>d?(d.interrupted?(tr("【音频存在中断】")+"\n"):"")+d.lines.map(l=>timecode(l.at)+" "+l.text).join("\n"):"";
 const onCopy=async(raw:boolean)=>{
   try {
    if(tab==="summary"&&currentBody&&paper.current)notifyAction(await copyMeetingSummary(paper.current,currentBody,raw));
    if(tab==="transcript"&&d?.lines.length){await copyMeetingText(transcriptText());notifyAction(tr("已复制原文"));}
   }catch{notifyAction(tr("复制未成功，可选中文字后复制。"));}
 };
 const reveal=(kind:"audio"|"template")=>{
   if(kind==="audio")setShowAudio(x=>!x);else setShowTemplate(x=>!x);
   if(kind==="template"||!compactPlayer)pane.current?.scrollTo({top:0});
 };
 const exportCurrent=()=>{
   if(tab==="summary"&&d&&currentBody)download(d.title+"-"+label(mode)+".md",currentBody);
   if(tab==="transcript"&&d?.lines.length)download(d.title+tr("-原始转写.txt"),transcriptText());
 };
 const canExport=!!(tab==="summary"?d?.summary:d?.stopped&&d.lines.length);
 const canListen=!!(!activeCapture&&d?.stopped&&(d.archive?.status==="ready"||d.archive?.status==="failed"||d.tracks.some(t=>t.ready&&t.seconds>0)));
 const actions:MeetingAction[]=d?[
  ...((narrow||phase==="recording")&&(currentBody||tab==="transcript"&&d.lines.length)?[{id:"copy",label:tr("复制")+label(mode),run:()=>onCopy(false)}]:[]),
  ...(canExport?[{id:"export",label:tr("导出")+label(mode),run:exportCurrent}]:[]),
  {id:"rename",label:tr("重命名"),run:()=>setRename(d.title)},
  ...(d.stopped&&d.lines.length?[{id:"find",label:tr("查找原话　⌘ F"),run:findRaw}]:[]),
  ...(compactPlayer?[{id:"manifest",label:tr("导出录音校验清单"),run:()=>{window.location.assign(M+"/"+d.id+"/archive/manifest.json");}}]:[]),
  ...(tab==="summary"?[
  ...(d.summary?[{id:"md",label:tr("复制 Markdown"),run:()=>onCopy(true)}]:[]),
  {id:"template",label:showTemplate?tr("收起总结模板"):tr("修改本场总结模板"),run:()=>reveal("template")},
 ]:[

  ...(!d.stopped?[{id:"template",label:showTemplate?tr("收起本场模板"):tr("本场总结模板"),run:()=>reveal("template")}]:[]),
  ...(d.stopped&&!d.pendingAudio&&d.tracks.some(t=>t.ready&&t.uploaded>0)?[{id:"redo",label:tr("从录音重新转写"),disabled:d.rebuild?.status==="running",run:rebuildTranscript}]:[]),
  ...(d.previousVersion?[{id:"previous",label:tr("导出上一版"),run:exportPrevious}]:[]),
  ...(d.asrError&&!d.autoRetry?[{id:"retry",label:tr("补转失败段"),run:()=>void api(M+"/"+d.id+"/retry",{body:{}}).then(()=>refresh()).catch(e=>setError(errorText(e)))}]:[]),
  ]),
  ...(edition?[{id:"all",label:tr("导出完整会议记录"),run:()=>{
    if(!d.edition)return;
    const parts=editionTabs.filter(v=>v!=="transcript").map(v=>"## "+label(v)+"\n\n"+editionText(d.edition!,v));
    download(d.title+tr("-会议记录.md"),["# "+d.title,shortDate(d.started),d.abstract,limited?tr("部分段落未整理，请核对原始转写。"):"",...parts,tr("## 原始转写"),transcriptText()].filter(Boolean).join("\n\n"));
  }}]:[])
 ]:[];
 const routineStatus=status==="录音已保存在本机。"||status===tr("录音已保存在本机。")||status===tr("录制已结束，继续等待保存回执和原文。");

 useLayoutEffect(()=>{
   const box=pane.current;if(!box)return;
   const previous=scrollByMeeting.current.get(scrollKey);
   box.scrollTop=previous??0;
   pinned.current=previous===undefined || box.scrollHeight-box.scrollTop-box.clientHeight<96;
   setFollowLatest(pinned.current);
 },[scrollKey]);
 useLayoutEffect(()=>{
   const box=pane.current;
   if(!box||phase!=="recording"||tab!=="transcript")return;
   const follow=()=>{
     if(window.getSelection()?.toString()&&box.scrollHeight-box.scrollTop>box.clientHeight+38){
       pinned.current=false;setFollowLatest(false);
     }
     if(pinned.current&&!window.getSelection()?.toString())box.scrollTop=box.scrollHeight;
   };
   follow();
   const observer=new ResizeObserver(follow);
   observer.observe(box);if(box.firstElementChild)observer.observe(box.firstElementChild);
   return ()=>observer.disconnect();
 },[phase,tab,scrollKey]);
 function jumpToSource(at:number){
   if(!d?.lines.length){notifyAction(tr("暂无可定位的原文"));return;}
   const nearest=d.lines.reduce((a,b)=>Math.abs(b.at-at)<Math.abs(a.at-at)?b:a);
   if(Math.abs(nearest.at-at)>30000){notifyAction(tr("未找到该时刻的原文"));return;}
   if(mode!=="transcript")setReturnMode(mode);
   if(showAudio)sync.stop();
   pinned.current=false;
   chooseTab("transcript",true);setShowAll(true);setFinding(false);if(!compactPlayer)setShowAudio(false);
   if(window.matchMedia("(max-width:799px)").matches)setAssistant(false);
   requestAnimationFrame(()=>{
     const line=pane.current?.querySelector<HTMLElement>('[data-line-at="'+nearest.at+'"]');
     if(!line)return;
     locate(line);
   });
 }
 function chooseTab(next:Mode,fromLink=false) {
   if(!d?.stopped)return;
   if(next!=="transcript")setFinding(false);
   if(!fromLink)setReturnMode(null);lastMode.current.set(d.id,next);
   setChoice({id:d.id,mode:next});setShowTemplate(false);
 }
 const liveView=(phase==="recording"||saving)&&!!d&&!d.stopped;
 const meetingTitle=(d&&rename!==null?<form className="lt-rename" onSubmit={async e=>{
         e.preventDefault();if(!rename.trim())return;
         try{await api(M+"/"+d.id+"/title",{body:{title:rename}});setRename(null);setQuery("");void refresh();}
         catch(e){setError(errorText(e));}
       }}><input autoFocus aria-label={tr("会议名称")} maxLength={140} value={rename} onChange={e=>setRename(e.target.value)} onKeyDown={e=>{if(e.key==="Escape")setRename(null);}}/><button>{tr("保存")}</button><button type="button" onClick={()=>setRename(null)}>{tr("取消")}</button></form>:
       <h1 className="ears-meeting-title">{d?<button data-hint={tr("重命名会议")} onClick={()=>setRename(d.title)}>{defaultName(d.title)?(d.stopped?tr("会议记录"):tr("实时转写")):d.title}<Glyph icon="edit"/></button> :!loaded||selected?tr("读取会议中…"):tr("开始一场记录")}</h1>);
 const meetingTools=(d&&<div className="ears-doc-actions lt-tools">
       {(tab==="transcript"||marks.marks.length>0||showAudio)&&<HighlightMenu key={d.id} state={marks} jump={jumpToSource} current={currentCue}/>}
       {canListen&&<Action icon="audio" label={showAudio?tr("收起录音"):tr("回听录音")} aria-pressed={showAudio} onClick={()=>reveal("audio")}/>}
       {!narrow&&!liveView&&(currentBody||tab==="transcript"&&d.lines.length>0)&&<Action icon="copy" label={tr("复制")+(locale==="en"?label(mode).toLowerCase():label(mode))} onClick={()=>void onCopy(false)}/>}
       {prefs&&<Action className="lt-ai" icon="chat" label={assistant?tr("收起问答"):tr("问本场")} aria-expanded={assistant} onClick={()=>toggleAssistant(!assistant)}/>}
       <MeetingActions key={d.id+":"+mode} actions={actions} name={tr("更多操作")}/>
      </div>);
 const firstMeeting=loaded&&!selected&&!d&&list.length===0;
 const recordInRail=historyVisible&&!narrow;
 const startButton=(starting||(!active&&!activeCapture))&&(
   <button type="button" className="lt-start" aria-busy={starting} disabled={!loaded||offline||starting} onClick={()=>void begin()}>
    <span aria-hidden="true" className="lt-record-symbol"/>{starting?tr("正在启动…"):tr("开始录音")}
   </button>
 );
 return (
 <div lang={locale} data-tone={display.tone} data-scale={display.scale} data-library={historyVisible&&(!activeCapture||starting)} data-live={liveView} className={"meeting-shell ears-shell ears-fixed bg-ink text-gray-100"}>
  <Hints/>
  {historyTarget&&<HistoryDelete target={historyTarget} close={closeHistoryMenu} removed={removedMeeting}/>}
  {actionNotice&&<div role="status" className="lt-toast">{actionNotice}</div>}
  <header className="ears-bar"><div className="ears-bar-inner">
   <div className="flex min-w-0 items-center gap-2.5">
    <button ref={historyButton} className="ears-rail-toggle lt-action" data-hint={historyVisible?tr("收起侧栏"):tr("展开侧栏")} type="button" aria-label={historyVisible?tr("收起历史会议"):tr("展开历史会议")} aria-controls="recordings" aria-expanded={historyVisible} onClick={()=>{if(narrow)setAssistant(false);toggleHistory(!historyVisible);}}>
     <Glyph icon="panel"/>
    </button>
    {liveView?meetingTitle:<div className="lt-identity"><img className="ears-mark" src={new URL("../lingting.png",import.meta.url).href} alt="" width={30} height={30}/>
    <div><strong>{tr("聆听")}</strong><span>{tr("听见重点，跟进行动")}</span></div></div>}
   </div>
   <div className="ears-top-actions">
     {liveView&&meetingTools}
     {!liveView&&!historyVisible&&<Action icon="search" label={tr("搜索会议  ⌘ K")} onClick={searchMeetings}/>}
     {d?.stopped&&!narrow&&<Action icon={reading?"collapse":"expand"} label={reading?tr("退出专注阅读"):tr("专注阅读")} aria-pressed={reading} onClick={()=>{setAssistant(reading&&defaultPanel());setReading(!reading);}}/>}
     {(!liveView||!narrow)&&<span className="lt-divider"/>}
     {!firstMeeting&&!recordInRail&&startButton}
     {phase==="recording"&&<div className="lt-recording" role="group" aria-label={tr("正在录音")}>
       <span className="lt-clock" role="timer"><i aria-hidden="true"/>{timecode(elapsed)}</span>
       <button type="button" className="lt-stop" aria-label={tr("结束录音")} data-hint={tr("结束并保存录音")} onClick={()=>void stop(false)}><i aria-hidden="true"/>{tr("结束")}</button>
     </div>}
     {active&&!activeCapture&&!resumable&&<Action icon="mic" label={tr("回到当前录音")} onClick={()=>focus(active.id)}/>}
     {saving&&<span className="lt-connecting" role="status">{tr("正在保存…")}</span>}
   <details ref={menu} className="meeting-menu">
    <summary aria-label={tr("设置")} data-hint={tr("设置")} className="lt-action lt-gear"><Glyph icon="settings"/></summary>
    <div className="meeting-menu-panel" onClick={e=>{if(!(e.target as Element).closest(".lt-language,.lt-option")&&(e.target as Element).closest("button,a")&&menu.current)menu.current.open=false;}}>

     <div className="lt-language" role="group" aria-label={tr("界面语言")}>
      <span>{tr("界面语言")}</span>
      {(["zh-CN","en"] as const).map(lang=><button key={lang} type="button" lang={lang}
       aria-pressed={locale===lang} onClick={()=>{setLanguage(lang);menu.current?.querySelector("summary")?.focus();}}>
       {lang==="zh-CN"?"中文":"English"}
      </button>)}
     </div>
     <div className="lt-option" role="group" aria-label={tr("外观")}>
      <span>{tr("外观")}</span>
      {(["day","system","night"] as const).map((theme,i)=>{
        const label=tr((["浅色","跟随系统","深色"] as const)[i]);
        return <Action key={theme} icon={theme} label={label} aria-pressed={display.theme===theme} onClick={()=>display.setTheme(theme)}/>;
      })}
     </div>
     <div className="lt-option" role="group" aria-label={tr("阅读字号")}>
      <span>{tr("阅读字号")}</span>
      {(["small","normal","large"] as const).map((size,i)=>{
        const label=tr((["紧凑字号","标准字号","大字号"] as const)[i]);
        return <button key={size} type="button" data-hint={label} aria-label={label} aria-pressed={display.scale===size} onClick={()=>display.setScale(size)}>{locale==="en"?"A":"字"}</button>;
      })}
     </div>
     {prefs&&<button onClick={()=>setEditPrefs(true)}>{tr("实时洞察")}<Glyph icon="next"/></button>}
     {<><button onClick={()=>{setShowAudioSettings(true);recordPanel.current?.scrollIntoView({block:"start"});}}>{tr("音频来源")}</button>
     <button onClick={()=>setPreflight(true)}>{tr("麦克风试录")}</button></>}
     {<button disabled={phase!=="idle"||!!active} onClick={()=>{setShowName(true);requestAnimationFrame(()=>pane.current?.scrollTo({top:0}));}}>{tr("下一场会议命名")}</button>}
     <button onClick={()=>void openSettings()}>{tr("转写与总结模板")}<Glyph icon="next"/></button>
     <button disabled={!asrMode||switchingAsr||phase!=="idle"} onClick={()=>void changeAsr()}>{switchingAsr?tr("切换中…"):asrMode==="local"?tr("本地转写 · 切换"):asrMode==="cloud"?tr("云端转写 · 切换"):tr("转写方式")}</button>
     {window.top===window.self&&<Link to="/studios">{tr("工作室")}</Link>}
     <button onClick={()=>{onLogout();}} disabled={phase!=="idle"}>{tr("退出登录 ·")} {user.name}</button>
    </div>
   </details>
   </div>
  </div></header>
  <main className={"ears-main-frame "+(historyVisible?"ears-with-history":"")}>
   <PaneDividers history={historyVisible} assistant={!!(prefs&&d&&assistant)}/>
   {narrow&&historyVisible&&<button className="ears-drawer-shade" type="button" aria-label={tr("关闭历史侧栏")} onClick={()=>toggleHistory(false,true)}/>}
   {historyVisible&&<aside id="recordings" className="ears-history-rail" aria-label={tr("历史会议")} onKeyDown={e=>{if(e.key==="Escape"){e.stopPropagation();toggleHistory(false,true);}}}>
    <div className="ears-history-head">
     <div className="lt-library"><h2>{tr("历史会议")}</h2>{narrow&&<Action icon="close" label={tr("关闭历史会议侧栏")} onClick={()=>toggleHistory(false,true)}/>}</div>
     {!firstMeeting&&recordInRail&&startButton}
     <label className="ears-search">
      <Glyph icon="search"/>
      <input ref={searchField} type="search" aria-label={tr("搜索会议")} placeholder={tr("搜索会议或原文")} onKeyDown={e=>{if(e.key==="Escape"&&query){e.preventDefault();e.stopPropagation();setQuery("");}if(e.key==="Enter"&&searched?.items[0]&&!activeCapture){focus(searched.items[0].id);if(narrow)toggleHistory(false,true);}}} maxLength={120} value={query} onChange={e=>setQuery(e.target.value)}/>
      {!query&&!narrow&&<kbd>⌘ K</kbd>}
     </label>
    </div>
    <div className="ears-history-scroll" role="region" aria-label={tr("历史会议列表")}>
     {query.trim()&&(searchError?<p className="ears-history-note" role="alert">{searchError}</p>:!searched?<p className="ears-history-note" role="status">{tr("正在搜索…")}</p>:searched.items.length===0?<p className="ears-history-note">{tr("没有匹配的会议。")}</p>:null)}
     {searched?.fallback&&<p className="ears-history-note">{tr("暂时仅搜索最近会议。")}</p>}
     {historyItems.map((m,i)=><Fragment key={m.id}>
      {(!i||new Date(historyItems[i-1].started).toDateString()!==new Date(m.started).toDateString())&&
       <h3 className="lt-day" title={shortDate(m.started)}>{dayLabel(m.started,today)}</h3>}
      <button onContextMenu={e=>{
        e.preventDefault();
        if(!m.stopped||activeCapture)return;
        const trigger=e.currentTarget,rect=trigger.getBoundingClientRect();
        const keyboard=e.clientX===0&&e.clientY===0;
        setHistoryTarget({item:{id:m.id,title:defaultName(m.title)?tr("会议记录"):m.title,started:m.started},trigger,x:keyboard?rect.left+12:e.clientX,y:keyboard?rect.bottom:e.clientY});
      }} aria-haspopup={m.stopped&&!activeCapture?"menu":undefined} aria-current={selected===m.id?"page":undefined} disabled={activeCapture&&selected!==m.id} onClick={()=>{if(selection.current!==m.id)focus(m.id);if(narrow)toggleHistory(false,true);}} className={"ears-history-item "+(selected===m.id?"selected":"")}>
      <HistoryLabel item={m} recording={phase==="recording"}/></button></Fragment>)}
     {!query.trim()&&!list.length&&<p className="ears-history-note">{tr("录音结束后，在这里回看会议。")}</p>}
     {searched?.more&&<p className="ears-history-note">{tr("显示前 60 条，输入更具体的名称或日期可缩小范围。")}</p>}
    </div>
   </aside>}
   <div className="lt-desk">
   <section className="ears-current" data-view={mode}>
    {!liveView&&!(firstMeeting&&(!activeCapture||starting))&&<header className="ears-doc-head" ref={recordPanel}>
     <div className="ears-title-row">
      <div className="min-w-0">
       <div className="meeting-eyebrow"><span aria-hidden="true" className={phase==="recording"?"ears-state live":"ears-state"}></span>{phase==="recording"?(tr("正在录音")):saving?tr("正在保存"):resumable?tr("录音未结束"):d?.stopped?<span className="lt-meta">
         <time dateTime={new Date(d.started).toISOString()}><Glyph icon="calendar"/>{shortDate(d.started)}　{new Date(d.started).toLocaleTimeString(language(),{hour:"2-digit",minute:"2-digit",hour12:false})}</time>
         <span><Glyph icon="duration"/>{Math.max(1,Math.round((d.stopped-d.started)/60000))} {tr("分钟")}</span>
       </span>:tr("会议录音")}</div>
       {meetingTitle}
      </div>
      {meetingTools}

     </div>
     {d&&<div className="ears-subnav">
      <div ref={tabBar} role="tablist" aria-label={tr("会议内容")} className="ears-tabs" onKeyDown={e=>{
       if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;
       e.preventDefault();
       const index=(available.indexOf(mode)+(e.key==="ArrowRight"?1:-1)+available.length)%available.length;
       const next=available[e.key==="Home"?0:e.key==="End"?available.length-1:index];
       chooseTab(next);requestAnimationFrame(()=>document.getElementById("ears-tab-"+next)?.focus());
      }}>
       {available.map(v=><button key={v} id={"ears-tab-"+v} role="tab" type="button" aria-selected={mode===v} aria-controls="ears-document-pane" tabIndex={mode===v?0:-1} onClick={()=>chooseTab(v)} aria-label={v==="transcript"&&d.stopped&&locale==="en"?tr("原始记录"):label(v)}>{label(v)}</button>)}

      </div>
      <div className="ears-subtools">
       {phase==="recording"&&<span className="ears-substatus">{signal==="stalled"?tr("收音中断"):signal==="quiet"?tr("暂未检测到声音"):micLabel||tr("麦克风")}</span>}

      </div>
     </div>}
    </header>}
    <div id="lt-shelf" className={prefs?.position}/>
    {d&&compactPlayer&&showAudio&&!activeCapture&&<div className="lt-playbar">
      <audio key={d.id} ref={player} preload="metadata" controls aria-label={tr("整场录音")} src={M+"/"+d.id+"/archive/recording.wav"} onError={()=>notifyAction(tr("录音暂时无法播放，请检查本机存档"))}/>
      {["transcript","chapters","clean"].includes(mode)&&<Action icon="follow" label={sync.following?tr("暂停跟随"):tr("跟随播放")} aria-pressed={sync.following} onClick={sync.following?sync.stop:sync.resume}/>}
      <select aria-label={tr("播放速度")} defaultValue="1" onChange={e=>{if(player.current)player.current.playbackRate=Number(e.target.value);}}>
       {[.75,1,1.25,1.5,2].map(speed=><option key={speed} value={speed}>{speed}×</option>)}
      </select>
      <a data-hint={tr("下载录音")} aria-label={tr("下载录音")} href={M+"/"+d.id+"/archive/recording.wav"}><Glyph icon="download"/></a>
      <Action icon="close" label={tr("收起播放器")} onClick={()=>setShowAudio(false)}/>
    </div>}
    {d&&finding&&mode==="transcript"&&<div className="lt-find" role="search" aria-label={tr("场内查找")}>
      <input ref={findField} type="search" placeholder={tr("查找本场原话")} aria-label={tr("查找本场原话")} maxLength={120} value={term}
        onChange={e=>{setTerm(e.target.value);setHit(0);}}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing)return;
          if(e.key==="Enter"){e.preventDefault();moveHit(e.shiftKey?-1:1);}
          if(e.key==="Escape"){e.preventDefault();e.stopPropagation();setFinding(false);pane.current?.focus();}
        }}/>
      <span aria-live="polite">{term.trim()?(matches.length?(hit+1)+" / "+matches.length:tr("无匹配")):""}</span>
      <Action icon="prev" label={tr("上一处")} disabled={!matches.length} onClick={()=>moveHit(-1)}/>
      <Action icon="next" label={tr("下一处")} disabled={!matches.length} onClick={()=>moveHit(1)}/>
      <Action icon="close" label={tr("关闭查找")} onClick={()=>setFinding(false)}/>
    </div>}
    {settingsOffline&&!offline&&<div className="lt-offline" role="status">{tr("设置暂时不可用。")}<button onClick={()=>retrySettings(n=>n+1)}>{tr("重新连接")}</button></div>}
    {offline&&<div className="lt-offline" role="status">{tr("连接中断，已保存的记录仍在。")}<button onClick={()=>void refresh()}>{tr("重新连接")}</button></div>}
    {d?.stopped&&mode==="transcript"&&(progress||watchNotes===d.id)?<div className="lt-note-link">
      <span role="status">{progress?.title??tr("纪要已生成")}</span>
      <button onClick={()=>chooseTab(notesMode)}>{progress?(progress.problem?tr("查看原因"):tr("查看进度")):tr("查看纪要")}<Glyph icon="next"/></button>
    </div>:d&&returnMode&&mode==="transcript"&&<button className="lt-back" onClick={()=>chooseTab(returnMode)}><Glyph icon="back"/>{tr("返回")}{label(returnMode)}</button>}
    <div ref={pane} className="ears-pane-scroll" id="ears-document-pane" tabIndex={0} role={liveView?"region":d?"tabpanel":undefined} aria-label={liveView?tr("实时转写"):undefined} aria-labelledby={!liveView&&d?"ears-tab-"+mode:undefined} onScroll={e=>{const el=e.currentTarget;scrollByMeeting.current.set(scrollKey,el.scrollTop);pinned.current=el.scrollHeight-el.scrollTop-el.clientHeight<38;setFollowLatest(pinned.current);
       if(!pinned.current&&phase==="recording"&&!showAll&&d&&d.lines.length>=180)setShowAll(true);}}>
     <div className="ears-pane-inner" key={scrollKey}>
      {error&&<p className="ears-pane-notice text-rec" role="alert">{error}</p>}
      {status&&!routineStatus&&<p className="ears-pane-notice text-gray-400" role="status">{status}</p>}
      {phase==="recording"&&signal==="stalled"&&<p role="alert" className="ears-pane-notice text-rec">{tr("没有收到新音频，请检查麦克风，先不要关闭页面。")}</p>}
      {resumable&&<div className="ears-pane-actions">{<Button onClick={()=>void begin(active??undefined)} disabled={!active}>{tr("继续录一段")}</Button>}<Button variant="ghost" onClick={closeOrphan}>{tr("结束这场会议")}</Button></div>}
      {loaded&&(!selected||d)&&(starting||(!activeCapture&&!active))&&(showName||showAudioSettings||!d)&&<div className="ears-session-options">
       {!d&&<div className="lt-first"><div aria-hidden="true" className="lt-wave">{[4,7,5,12,8,20,34,19,10,27,48,30,14,23,11,6,13,7,4].map((height,i)=><i key={i} style={{height}}/>)}</div>
        <h1>{tr("记录第一场会议")}</h1><p>{assistantEnabled?tr("会中抓重点，会后看纪要、跟进待办。"):tr("录音保存在本机。配置转写和总结后，会议结束时会自动生成纪要。")}</p>{firstMeeting&&startButton}</div>}
       {<button className="ears-quiet" onClick={()=>setShowName(!showName)} aria-expanded={showName}><span aria-hidden="true">{showName?"−":"+"}</span> {title||tr("添加会议名")}</button>}
       {showName&&<Input className="mt-2 max-w-sm" aria-label={tr("下一场会议名称")} placeholder={tr("例如：项目周会")} value={title} onChange={e=>setTitle(e.target.value)}/>}
       {showAudioSettings&&<label className="mt-3 block max-w-xs text-sm">{tr("麦克风")}<Select value={mic} onChange={setMic} options={[{value:"",label:tr("系统默认输入")},...devices.map((m,i)=>({value:m.deviceId,label:m.label||((tr("音频输入")+" ")+(i+1))}))]}/></label>}
      </div>}
    {showAudio&&!compactPlayer&&!activeCapture&&d?.stopped&&<section className="ears-audio-open" aria-label={tr("回听与下载录音")}>
    <div className="flex items-center justify-between gap-2"><strong className="text-sm">{tr("录音")}</strong><button className="meeting-link" onClick={()=>setShowAudio(false)} aria-label={tr("收起录音")}><Glyph icon="close"/></button></div>
    {d?.archive&&<div className="mt-4 rounded-xl border border-edge bg-panel/40 p-3 text-sm" aria-label={tr("录音原始档案")}>
      <div className="font-medium">{d.archive.status==="ready"?tr("原始录音已封存"):d.archive.status==="failed"?tr("录音未能封存"):d.archive.status==="sealing"?tr("正在封存原始录音"):tr("等待封存原始录音")}</div>
      {d.archive.status==="ready"?<div className="mt-2 flex flex-wrap gap-3">
        <a className="text-accent-2 hover:underline" href={M+"/"+d.id+"/archive/recording.wav"}>{tr("下载整场 WAV")}</a>
        <a className="text-accent-2 hover:underline" href={M+"/"+d.id+"/archive/manifest.json"}>{tr("下载时间与校验清单")}</a>
      </div>:d.archive.status==="failed"?<><p className="mt-1 text-gray-400">{d.archive.error}</p><Button variant="ghost" onClick={()=>void api(M+"/"+d.id+"/archive/retry",{body:{}}).then(()=>refresh()).catch(e=>setError(errorText(e)))}>{tr("重新封存")}</Button></>:<p className="mt-1 text-gray-400">{tr("原始分片仍在本机，封存不影响转写或总结。")}</p>}
      {d.archive.status==="ready"&&<p className="mt-1 text-gray-400">{tr("WAV 只含真正录到的声音；未录到的时间另记在清单里。")}</p>}
    </div>}
    {!!d?.tracks.some(t=>t.ready&&t.seconds>0)&&<div className="mt-4 space-y-3">{d.tracks.filter(t=>t.ready&&t.seconds>0).map((t,i)=>{
      const src=M+"/"+d.id+"/wav/"+t.id;
      return <div key={t.id} className="flex flex-wrap items-center gap-3"><audio preload="none" controls className="max-w-full" src={src} aria-label={(tr("录音段")+" ")+(i+1)}/><a className="text-sm font-medium text-accent-2" href={src+"?download=1"}>{tr("下载 WAV")} {d.tracks.length>1?"· "+(i+1):""}</a></div>;
    })}</div>}
    </section>}
      {d&&tab==="transcript"&&<>
    {d?.interrupted&&<p className="mt-3 text-sm text-amber-300">{tr("录音曾中断；缺录区间不计为已有证据。")}</p>}
    {d?.asrError&&(!d.stopped||!d.autoRetry)&&<p className={"mt-3 text-sm "+(d.autoRetry?"text-gray-500":"text-rec")} role="status">{d.autoRetry?tr("音频已保存，正在自动补转。"):d.asrError}</p>}
    {d?.finalPass?.status==="failed"&&!d.rebuild?.error&&<p className="mt-3 text-sm text-rec" role="alert">{d.finalPass.error}</p>}
    {d?.rebuild?.status==="failed"&&<p className="mt-3 text-sm text-rec" role="alert">{d.rebuild.error}</p>}
    <div className="ears-transcript mt-4">
     {!visibleLines?.length&&!d?.partial?.length?<p className=" py-5 text-center text-sm text-gray-400">{d&&!d.asrConfigured?tr("未配置 ASR。音频仍会保存，可稍后补转。"):d?.stopped?tr("暂未收到可显示的原文。录音和转写状态彼此独立。"):signal==="sound"?tr("正在接收声音，等待第一句转写…"):tr("开始说话后，这里会显示实时原文。")}</p>:visibleLines?.map(l=><div key={l.key} data-cue={l.at} data-marked={marks.active.has(l.at)} data-line-key={l.key} data-line-at={l.at} data-match={l.key===hitKey} className="flex gap-3 border-b border-edge/50 py-2.5 last:border-0">{compactPlayer?<button disabled={activeCapture} className="lt-replay shrink-0 font-mono text-xs leading-6" aria-label={(tr("从")+" ")+timecode(l.at)+(" "+tr("回听"))} data-hint={tr("从这里回听")} onClick={()=>listen(l.at)}>{timecode(l.at)}</button>:<time className="ears-time shrink-0 font-mono text-xs leading-6">{liveView?timecode(l.at).replace(/^00:/,""):timecode(l.at)}</time>}<div className="min-w-0"><p className="whitespace-pre-wrap break-words text-sm leading-6">{finding?highlight(l.text,term):l.text}</p></div><Action className="lt-mark" icon="bookmark" aria-pressed={marks.active.has(l.at)} label={(marks.active.has(l.at)?tr("取消标记"):tr("标记重点"))+" · "+timecode(l.at)} onClick={()=>marks.toggle(l.at)}/></div>)}
     {d?.partial?.map(l=><div key={l.key} className="lt-partial flex gap-3 py-2.5 text-gray-400"><time className="ears-time shrink-0 font-mono text-xs leading-6">{liveView?timecode(l.at).replace(/^00:/,""):timecode(l.at)}</time><p className="text-sm leading-6">{l.text}<span className="lt-caret" aria-label={tr("识别中")}/></p></div>)}
     {d&&!d.stopped&&d.lines.length>180&&!showAll&&<button className="text-sm text-accent-2" onClick={()=>setShowAll(true)}>{tr("展开完整原文")}</button>}
    </div>

       {!d.stopped&&showTemplate&&<div className="mt-2"><label htmlFor="live-meeting-template" className="sr-only">{tr("本场总结模板")}</label><textarea value={template} onChange={e=>{setTemplateDirty(true);setTemplate(e.target.value);}} id="live-meeting-template" rows={4} className="w-full rounded-lg border border-edge bg-ink p-3 text-sm"/><Button variant="ghost" disabled={!template.trim()} onClick={()=>void saveTemplate()}>{tr("保存本场模板")}</Button></div>}
      </>}
      {d&&tab==="summary"&&<div id="meeting-summary-area">
    {limited>0&&<p className="lt-limited">{locale==="en"?`${limited} unedited ${limited===1?"passage was":"passages were"} excluded from notes. See the transcript.`:`${limited} 段未整理，未纳入纪要。请在逐字稿中核对。`}</p>}
    {progress&&<MeetingProgress step={progress} lines={d.lines} marked={marks.active} previous={!!d.summary}
      jump={jumpToSource} stamp={timecode} read={()=>chooseTab("transcript")} recover={recoverNotes} busy={!!recovering}/>}
    {showTemplate&&<><label htmlFor="meeting-template" className="mt-5 block text-sm text-gray-300">{tr("这场会议的纪要要求")}</label>
     <textarea id="meeting-template" rows={4} className="mt-2 w-full rounded-lg border border-edge bg-ink/65 p-3 text-sm leading-6" value={template} onChange={e=>{setTemplateDirty(true);setTemplate(e.target.value);}}/>
     <div className="mt-3 flex flex-wrap gap-2"><Button onClick={()=>void saveTemplate()} disabled={!template.trim()||d.summaryState==="running"||(d.summaryState==="pending_remote"&&!templateDirty)}>{d.stopped&&!finalNotReady?tr("按此模板重新生成"):tr("保存本场模板")}</Button></div>
    </>}
    {d.summary&&d.summaryState!=="ready"&&<p className="ears-pane-notice text-gray-500">{d.summaryState==="failed"?tr("上次生成失败，已保留上一版。"):tr("以下为上一版，完成后自动更新。")}</p>}
    {edition&&mode==="chapters"?<div className="lt-chapters" ref={paper}>
     {edition.chapters.map((c,i)=><article key={i} data-cue={c.at}>
      <button onClick={()=>jumpToSource(c.at)} aria-label={tr("定位原始转写")+" "+timecode(c.at)} data-hint={tr("定位原始转写")}>{timecode(c.at)}</button>
      <div><h3>{c.title}</h3><p>{c.summary}</p></div>
     </article>)}
    </div>:edition&&mode==="clean"?<div className="lt-clean" ref={paper}>
     {edition.transcript.map((p,i)=><section key={p.n}>
       {p.topic!==edition.transcript[i-1]?.topic&&<h3>{p.original&&p.topic==="未整理的原始转写"?tr("未整理的原始转写"):p.topic}</h3>}
       <div data-cue={p.at}><button onClick={()=>jumpToSource(p.at)} aria-label={tr("定位原始转写")+" "+timecode(p.at)} data-hint={tr("定位原始转写")}>{timecode(p.at)}</button><p>{p.original&&<small className="lt-raw">{tr("未整理")}</small>}{p.text}</p></div>
     </section>)}
    </div>:currentBody?<MeetingSummary value={currentBody} paper={paper}/>:null}
    {edition&&mode==="overview"&&<nav className="lt-index" aria-label={tr("章节速览")}>
       <button onClick={()=>chooseTab("chapters")}><strong>{tr("章节速览")} <small>{edition.chapters.length}</small></strong><span>{tr("查看全部")} <Glyph icon="next"/></span></button>
       {edition.chapters.map((c,i)=><button key={i} onClick={()=>openChapter(i)} data-hint={tr("定位章节")+" · "+timecode(c.at)}><em aria-hidden="true">{String(i+1).padStart(2,"0")}</em><span>{c.title}</span><b>↗</b></button>)}
    </nav>}

      </div>}
     </div>
    </div>
   {phase==="recording"&&tab==="transcript"&&!followLatest&&<button className="lt-follow" onClick={()=>{const el=pane.current;if(el){pinned.current=true;setFollowLatest(true);el.scrollTop=el.scrollHeight;}}}>{tr("↓ 回到最新原文")}</button>}
   </section>
   {d&&<PassageTools key={scrollKey} pane={pane} polish={map.polish?key=>{
      const line=d.lines.find(l=>l.key===key);
      if(line)setPolish({id:d.id,line});
    }:undefined} copy={async text=>{
      try{await copyMeetingText(text);notifyAction(tr("已复制原文"))}catch{notifyAction(tr("复制未成功，可选中文字后复制。"))}
    }} ask={prefs?text=>{setQuote({id:d.id,text});setAssistant(true)}:undefined}/>}
   {polish&&d?.id===polish.id&&<PolishLine id={d.id} line={polish.line} close={()=>setPolish(null)} notice={notifyAction}/>}
   {prefs&&d&&<MeetingQuestions map={map} chapters={edition?.chapters} quote={quote?.id===d.id?quote:undefined} key={d.id} id={d.id} live={!d.stopped&&!saving} hasText={d.lines.length>0} prefs={prefs} drafts={drafts.current} jump={jumpToSource} open={assistant} toggle={toggleAssistant}/>}
   </div>
  </main>
  {editPrefs&&prefs&&<InsightPreferences prefs={prefs} save={p=>{setPrefs(p);notifyAction(tr("洞察设置已保存"));}} close={()=>setEditPrefs(false)}/>}
  {preflight&&<MicPreflight deviceId={mic} onClose={()=>setPreflight(false)}/>}
  {settings&&<dialog className="lt-config lt-templates" aria-label={tr("转写与总结模板")} onCancel={()=>setSettings(null)}><form onSubmit={saveSettings} ref={settingsForm} className="space-y-4" aria-label={tr("转写与总结模板")}>
    <header><h2>{tr("转写与总结模板")}</h2><button type="button" aria-label={tr("关闭设置")} onClick={()=>setSettings(null)}><Glyph icon="close"/></button></header>
    <label className="block text-sm">{tr("新会议的默认总结模板")}<textarea name="template" rows={5} required defaultValue={settings.template} className="mt-2 w-full rounded-xl border border-edge p-3"/></label>
    {settings.summaryKind==="assistant"&&<p className="text-xs text-gray-400">{tr("洞察、问答与总结使用部署者配置的模型")}</p>}
    <details className="lt-advanced" onToggle={e=>{if(e.currentTarget.open)e.currentTarget.dataset.edit="1";}} open={settings.summaryKind!=="assistant"}><summary>{settings.summaryKind==="assistant"?tr("高级转写设置"):tr("模型与转写设置")}</summary><div className="space-y-4">
    <Button type="button" variant="ghost" onClick={applyPreset}>{settings.summaryKind==="assistant"?tr("恢复百炼转写预设"):tr("使用阿里云百炼预设")}</Button>
    {settings.summaryKind==="assistant"?null:<>
    <p className="text-xs leading-5 text-gray-400">{tr("首次使用最少只需一项：在下方填入阿里云百炼（DashScope）API Key，其余已按公开接口预填。没有内置模型；留空可只录音。当前仅限本机。")}</p>
    <label className="text-sm text-gray-300">{tr("阿里云百炼 API Key（ASR 与总结共用）")}<Input name="bailianKey" type="password" autoComplete="off" placeholder="sk-…"/></label></>}
   <div className="grid gap-4 sm:grid-cols-2">
     <label className="text-sm text-gray-300">{tr("云端 ASR 接口类型")}<Select value={settings.asrKind||"multipart"} onChange={v=>setSettings({...settings,asrKind:v as Settings["asrKind"]})} options={[{value:"multipart",label:tr("兼容音频转写（WAV multipart）")},{value:"bailian-audio",label:tr("阿里云百炼短音频 ASR")},{value:"bailian-stream",label:tr("阿里云百炼 3.1 实时流式 ASR")}]}/><input type="hidden" name="asrKind" value={settings.asrKind||"multipart"}/></label>
     {settings.summaryKind==="assistant"?null:<label className="text-sm text-gray-300">{tr("总结方式")}<Select value={settings.summaryKind||"chat"} onChange={v=>setSettings({...settings,summaryKind:v as Settings["summaryKind"]})} options={[{value:"chat",label:tr("兼容 Chat Completions")},{value:"bailian-app",label:tr("阿里云百炼应用")},{value:"bailian-managed",label:tr("阿里云百炼托管智能体")}]}/><input type="hidden" name="summaryKind" value={settings.summaryKind||"chat"}/></label>}
   </div>
   {([["asrUrl",tr("ASR 完整接口地址")],["asrModel",tr("ASR 模型名（接口不要求时留空）")],["language",tr("语言提示（可选）")],["summaryUrl",tr("总结完整接口地址")],["summaryModel",settings.summaryKind==="bailian-managed"?tr("百炼智能体 ID"):tr("总结模型名")]] as const).filter(([k])=>settings.summaryKind!=="assistant"||!k.startsWith("summary")).map(([k,label])=>
      <label key={k} className="block text-sm text-gray-300">{label}<Input name={k} className="mt-1" defaultValue={settings[k]||""} placeholder={k==="asrUrl"?(settings.asrKind==="bailian-stream"?"https://…/api-ws/v1/inference":settings.asrKind==="bailian-audio"?"…/api/v1/services/aigc/multimodal-generation/generation":"…/v1/audio/transcriptions"):k==="summaryUrl"?(settings.summaryKind==="bailian-app"?tr("…/api/v1/apps/实际应用ID/completion"):settings.summaryKind==="bailian-managed"?"…/api/v1/agentstudio":"…/v1/chat/completions"):undefined}/></label>)}
   <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-sm">{tr("ASR 密钥")}<Input name="asrKey" type="password" placeholder={settings.hasAsrKey?tr("已保存，留空不变"):tr("可选")}/><span className="text-xs text-gray-400"><input type="checkbox" name="clearAsr"/> {tr("清除旧密钥")}</span></label>
      {settings.summaryKind!=="assistant"&&<label className="text-sm">{tr("总结密钥")}<Input name="summaryKey" type="password" placeholder={settings.hasSummaryKey?tr("已保存，留空不变"):tr("可选")}/><span className="text-xs text-gray-400"><input type="checkbox" name="clearSummary"/> {tr("清除旧密钥")}</span></label>}
   </div>
    </div></details>
   {settingsError&&<p role="alert" className="text-sm text-rec">{settingsError}</p>}
   <footer><button type="button" onClick={()=>setSettings(null)}>{tr("取消")}</button><button type="submit">{tr("保存设置")}</button></footer>
  </form></dialog>}
 </div>
 );
}
