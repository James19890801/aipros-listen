import { useEffect,useRef,useState,type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api,type User } from "../lib/api";
import { Button,Card,Input,Select } from "../components/ui";
import { openMeetingCapture, type AudioInput, type MeetingCapture } from "../lib/recorder/meeting-capture";
import { RecordingEngine } from "../lib/recorder/recorder";
import { scanRecoverable,resumeUploads } from "../lib/recorder/recovery";
import type { UploadHealth } from "../lib/recorder/upload-manager";

type Entry={id:string;title:string;started:number;stopped:number|null;stage:string;interrupted:number};
type Line={key:string;at:number;text:string};
type Track={id:string;at:number;ready:boolean;uploaded:number;expected:number|null;seconds:number};
type Detail={id:string;title:string;started:number;stopped:number|null;interrupted:boolean;template:string;summary:string|null;summaryState:string;error:string|null;asrConfigured:boolean;summaryConfigured:boolean;lines:Line[];tracks:Track[];pendingAudio:number;asrError?:string};
type Settings={asrKind?:"multipart"|"bailian-audio";summaryKind?:"chat"|"bailian-app"|"bailian-managed";asrUrl?:string;asrModel?:string;language?:string;summaryUrl?:string;summaryModel?:string;template?:string;hasAsrKey?:boolean;hasSummaryKey?:boolean};
type Start={id:string;sessionId:string;token:string;started:number;serverNow:number};
type Live={id:string;engine:RecordingEngine;capture:MeetingCapture;release:()=>void;started:number;stopping:boolean};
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
 const [audioInput,setAudioInput]=useState<AudioInput>("both");
 const [mic,setMic]=useState("");
 const [showAudioSettings,setShowAudioSettings]=useState(false);
 const [devices,setDevices]=useState<MediaDeviceInfo[]>([]);
 const [phase,setPhase]=useState<"idle"|"starting"|"recording"|"stopping">("idle");
 const [status,setStatus]=useState("");
 const [error,setError]=useState("");
 const [elapsed,setElapsed]=useState(0);
 const [settings,setSettings]=useState<Settings|null>(null);
 const [settingsError,setSettingsError]=useState("");
 const [showAll,setShowAll]=useState(false);
 const live=useRef<Live|null>(null), selection=useRef<string|null>(null), recovered=useRef(new Set<string>());
 const updating=useRef(false), scroll=useRef<HTMLDivElement>(null), stopBusy=useRef(false);
 useEffect(()=>{
   const md=navigator.mediaDevices;
   if(!md?.enumerateDevices)return;
   let alive=true;
   const scan=()=>void md.enumerateDevices().then(rows=>{if(alive)setDevices(rows.filter(d=>d.kind==="audioinput"&&d.deviceId&&d.deviceId!=="default"));}).catch(()=>undefined);
   scan();md.addEventListener("devicechange",scan);
   return ()=>{alive=false;md.removeEventListener("devicechange",scan);};
 },[phase]);
 const refresh=async ()=>{
  if(updating.current)return;updating.current=true;
  try{
   const l=await api<{meetings:Entry[]}>(M);setList(l.meetings);
   const id=selection.current || l.meetings[0]?.id;
   if(!id)return;
   if(!selection.current){selection.current=id;setSelected(id);}
   const d=await api<Detail>(M+"/"+id);
   if(selection.current===id)setDetail(d);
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
       resumeUploads([item],(_id,h)=>{setHealth(h);if(h.state==="failed"){setError("补传遇到冲突，已保留本地音频。");}},()=>{
         recovered.current.delete(item.meta.localId);setStatus("上次保存在本机的分片已补传。");void refresh();
       });
     }
   };
   try{
     if(navigator.locks)await navigator.locks.request("tributary-microphone",{ifAvailable:true},async l=>{if(l)await run();});
   }catch(e){setError(errorText(e));}
 };
 useEffect(()=>{
   void refresh();void recover();void syncStop();
   const timer=setInterval(()=>{if(!live.current)void refresh();void syncStop();},1800);
   const online=()=>{void syncStop();void recover();void refresh();};
   const unload=(event:BeforeUnloadEvent)=>{if(live.current){event.preventDefault();}};
   window.addEventListener("online",online);window.addEventListener("beforeunload",unload);
   return ()=>{clearInterval(timer);window.removeEventListener("online",online);window.removeEventListener("beforeunload",unload);};
 },[]);
 useEffect(()=>{if(detail?.id===selected&&!templateDirty)setTemplate(detail.template);},[detail?.id,detail?.template,selected,templateDirty]);
 useEffect(()=>{
   const box=scroll.current;if(box&&phase==="recording")box.scrollTop=box.scrollHeight;
 },[detail?.lines.length,phase]);
 useEffect(()=>{
   if(phase!=="recording")return;
   const painted=setInterval(()=>void refresh(),750);
   const timer=setInterval(()=>{
      const s=live.current;if(!s)return;
      setElapsed(Date.now()-s.started);
      if(Date.now()-s.started>=HOUR_LIMIT)void stop(false);
      else if(!s.engine.isRecording||!s.capture.alive())void stop(true);
   },700);
   return ()=>{clearInterval(timer);clearInterval(painted);};
 },[phase]);
 function focus(id:string){
   if(live.current&&live.current.id!==id)return;
   selection.current=id;setSelected(id);setDetail(null);setTemplateDirty(false);setShowAll(false);void refresh();
 }
 async function begin(existing?:Entry){
  if(live.current||phase!=="idle")return;
  if(localStorage.getItem(STOP_PENDING)){setError("上次停录还未收到服务确认，请等网络恢复。");return;}
  setPhase("starting");setError("");setHealth(null);setStatus("");
  let capture:MeetingCapture|undefined, release:(()=>void)|undefined, id:string|undefined;
  try{
   // Chrome must open the picker directly in the click's activation, before awaiting a lock or network request.
   if(audioInput!=="mic")capture=await openMeetingCapture(audioInput,mic);
   release=await acquire();
   const quota=await navigator.storage?.estimate?.();
   if(quota?.quota&&quota.quota-(quota.usage||0)<520e6)throw new Error("浏览器可用空间不足，暂不开始长录。");
   void navigator.storage?.persist?.().catch(()=>false);
   capture??=await openMeetingCapture(audioInput,mic);
   if(existing&&Date.now()-existing.started>=HOUR_LIMIT)throw new Error("这场会议已超过 4 小时，请结束并新建一场。");
   const body={id:existing?.id??crypto.randomUUID(),title:title.trim(),resume:!!existing};
   let issued:Start;const before=Date.now();
   try{issued=await api<Start>(M,{body});}
   catch(e){if(e instanceof TypeError){issued=await api<Start>(M,{body});}else throw e;}
   id=issued.id;focus(id);
   const engine=new RecordingEngine({sessionId:issued.sessionId,participantToken:issued.token,preset:"audio",solo:true,
      onAggregateHealth:setHealth,
      onError:(m)=>{setError(m);if(live.current&&!live.current.stopping)void stop(true);}});
   live.current={id,engine,capture,release,started:Date.now()-Math.max(0,issued.serverNow-issued.started),stopping:false};
   await engine.startPcmTrack(id,issued.started,issued.serverNow-Math.round((before+Date.now())/2),capture.stream);
   if(!engine.isRecording||!capture.alive())throw new Error("声音来源未进入录音状态");
   for(const t of capture.watched)t.onended=()=>{if(live.current&&!live.current.stopping){setError("声音来源已断开或停止共享，保存已录到的音频。");void stop(true);}};
   setElapsed(0);setPhase("recording");setStatus(capture.note ? capture.note+" "+(capture.source==="mic"?"本场仅录麦克风，不会收录页面声音。":"本场仅录页面声音，不会收录麦克风。") : "录音在本机保存，网络中断时会等待补传。");void refresh();
  }catch(e){
   if(live.current&&live.current.id===id) await stop(true);
   else {capture?.close();release?.();setPhase("idle");}
   setError(errorText(e));
  }
 }
 async function stop(interrupted:boolean){
   const r=live.current;if(!r||r.stopping)return;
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
 const d=detail?.id===selected?detail:null, active=list.find(m=>m.stopped===null);
 const resumable=!!d&&!d.stopped&&phase==="idle";
 const summaryStage=!d?"尚未开始":!d.stopped?"录音结束后生成":d.summaryState==="ready"?"已完成":d.summaryState==="running"?"生成中":d.summaryState==="failed"?"生成失败":d.pendingAudio?"等待音频保存":!d.asrConfigured?"请先配置 ASR":!d.summaryConfigured?"请配置总结模型":"等待原文定稿";
 const visibleLines=showAll?d?.lines:d?.lines.slice(-180);
 return (
 <div lang="zh-CN" className="min-h-screen bg-ink text-gray-100">
  <header className="border-b border-edge bg-panel/75"><div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-6 py-4">
   <div><div className="text-xs font-semibold tracking-[0.26em] text-accent-2">TRIBUTARY · LOCAL</div><p className="mt-1 text-sm text-gray-400">{user.name}的个人录音台</p></div>
   <div className="flex flex-wrap items-center gap-2"><Link to="/studios" className="rounded-lg px-3 py-2 text-sm text-gray-400 hover:bg-panel-2">原版工作室</Link><Button variant="ghost" onClick={()=>void openSettings()}>模型与模板</Button><Button variant="ghost" onClick={onLogout} disabled={phase!=="idle"}>退出</Button></div>
  </div></header>
  <main className="mx-auto grid max-w-7xl items-start gap-6 px-6 py-8 lg:grid-cols-[minmax(0,1fr)_280px]">
  <div className="min-w-0 space-y-5">
   <Card className="!rounded-2xl !p-6 sm:!p-8"><div className="mb-1 text-xs font-semibold tracking-widest text-accent-2">录音 · 原文 · 总结</div>
    <h1 className="text-3xl font-bold tracking-tight">{d?.title||"记录一场会议"}</h1>
    <p className="mt-2 text-sm text-gray-400">{phase==="recording"?"音频分片先保存在本机，再上传。":d?.stopped?"回看原文、下载录音，或换个模板重新总结。":"点开始即可。默认同时录网页声音和麦克风。"}</p>
    {phase==="recording"&&<div role="timer" className="mt-5 font-mono text-4xl tabular-nums text-white">● {timecode(elapsed)}</div>}
    {phase==="idle"&&(!active||resumable)&&<div className="mt-3">
     <button className="text-xs text-gray-400 hover:text-gray-200" type="button" onClick={()=>setShowAudioSettings(x=>!x)} aria-expanded={showAudioSettings}>音频设置</button>
     {showAudioSettings&&<div className="mt-2 space-y-2">
      <label className="block max-w-xs text-sm text-gray-300">声音来源
       <Select value={audioInput} onChange={v=>setAudioInput(v as AudioInput)} options={[
         {value:"mic",label:"麦克风 / 音频设备"},
         {value:"tab",label:"Chrome 标签页声音"},
         {value:"both",label:"Chrome 标签页 + 麦克风 / 音频设备"}
       ]}/></label>
      {audioInput!=="tab"&&<label className="block max-w-xs text-sm text-gray-300">麦克风 / 音频设备
       <Select value={mic} onChange={setMic} options={[{value:"",label:"系统默认输入"},...devices.map((d,i)=>({value:d.deviceId,label:d.label||("音频输入 "+(i+1))}))]}/></label>}
      {audioInput!=="mic"&&<p className="text-xs text-gray-400">选正在发声的「Chrome 标签页」，勾选「共享标签页音频」。只保存声音，不录屏。</p>}
    </div>}
    </div>}
    {!active&&phase==="idle"&&<div className="mt-5 flex max-w-xl gap-3"><Input aria-label="下一场会议名称" placeholder="下一场会议名称（可选）" value={title} onChange={e=>setTitle(e.target.value)}/><Button className="shrink-0" onClick={()=>void begin()}>开始录音</Button></div>}
    {phase==="starting"&&<p className="mt-5 text-sm text-accent-2">正在打开选择的声音来源…</p>}
    {phase==="recording"&&<p className="mt-2 text-xs text-gray-300">正在采集：{live.current?.capture.source==="both"?"网页声音 + 麦克风":live.current?.capture.source==="tab"?"网页声音":"麦克风"}</p>}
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
   <Card className="!rounded-2xl !p-6"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-xl font-semibold">实时原文</h2><div className="flex flex-wrap gap-2">
     {d?.asrError&&<Button variant="ghost" onClick={()=>void api(M+"/"+d.id+"/retry",{body:{}}).then(refresh).catch(e=>setError(errorText(e)))}>补转失败段</Button>}
     {!!d?.lines.length&&<Button variant="ghost" onClick={()=>download(d.title+"-逐字稿.txt",(d.interrupted?"【音频存在中断】\n":"")+d.lines.map(l=>timecode(l.at)+" "+l.text).join("\n"))}>导出原文</Button>}
   </div></div>
    {d?.interrupted&&<p className="mt-3 text-sm text-amber-300">录音曾中断；缺录区间不计为已有证据。</p>}
    {d?.asrError&&<p className="mt-3 text-sm text-rec">{d.asrError}</p>}
    <div ref={scroll} className="mt-4 max-h-[460px] overflow-y-auto rounded-xl border border-edge bg-ink/65 p-4">
     {!visibleLines?.length?<p className=" py-5 text-center text-sm text-gray-400">{d&&!d.asrConfigured?"未配置 ASR。音频仍会保存，可稍后补转。":"会中原文按音频窗口逐段显示。"}</p>:visibleLines.map(l=><div key={l.key} className="flex gap-3 border-b border-edge/50 py-2.5 last:border-0"><time className="shrink-0 font-mono text-xs leading-6 text-accent-2">{timecode(l.at)}</time><p className="whitespace-pre-wrap break-words text-sm leading-6">{l.text}</p></div>)}
     {d&&d.lines.length>180&&!showAll&&<button className="text-sm text-accent-2" onClick={()=>setShowAll(true)}>展开完整原文</button>}
    </div>
    {!!d?.tracks.some(t=>t.ready&&t.seconds>0)&&<div className="mt-4 space-y-3">{d.tracks.filter(t=>t.ready&&t.seconds>0).map((t,i)=>{
      const src=M+"/"+d.id+"/wav/"+t.id;
      return <div key={t.id} className="flex flex-wrap items-center gap-3"><audio preload="none" controls className="max-w-full" src={src} aria-label={"录音段 "+(i+1)}/><a className="text-sm font-medium text-accent-2" href={src+"?download=1"}>下载 WAV {d.tracks.length>1?"· "+(i+1):""}</a></div>;
    })}</div>}
   </Card>
   <Card className="!rounded-2xl !p-6"><div className="flex items-center justify-between gap-3"><h2 className="text-xl font-semibold">会后总结</h2><span className="rounded-full bg-panel-2 px-3 py-1 text-xs text-gray-300">{summaryStage}</span></div>
    {d?.error&&<p className="mt-3 text-sm text-rec">{d.error}</p>}
    {d?.summary&&<><div className="mt-4 whitespace-pre-wrap break-words rounded-xl bg-ink/65 p-4 text-sm leading-7">{d.summary}</div>{d.summaryState!=="ready"&&<p className="mt-1 text-xs text-gray-500">上面是之前生成的版本。</p>}</>}
    {d?<><label htmlFor="meeting-template" className="mt-5 block text-sm text-gray-300">本场总结模板 · 可直接写字</label>
     <textarea id="meeting-template" rows={4} className="mt-2 w-full rounded-lg border border-edge bg-ink/65 p-3 text-sm leading-6" value={template} onChange={e=>{setTemplateDirty(true);setTemplate(e.target.value);}}/>
     <div className="mt-3 flex flex-wrap gap-2"><Button onClick={()=>void saveTemplate()} disabled={!template.trim()||d.summaryState==="running"}>{d.stopped?"按此模板重新生成":"保存本场模板"}</Button>{d.summary&&<Button variant="ghost" onClick={()=>download(d.title+"-总结.md",d.summary!)}>导出总结</Button>}</div>
    </>:<p className="mt-3 text-sm text-gray-400">录完且原文就绪后，按你配置的模型和模板生成。改模板不会重转音频。</p>}
   </Card>
  </div>
  <aside><Card className="!rounded-2xl"><h2 className="mb-4 text-sm font-semibold text-gray-300">我的会议</h2>
    <div className="space-y-2">{list.map(m=><button key={m.id} aria-current={selected===m.id?"page":undefined} disabled={!!live.current&&selected!==m.id} onClick={()=>focus(m.id)} className={"block w-full rounded-lg px-3 py-2.5 text-left text-sm transition "+(selected===m.id?"bg-panel-2 ring-1 ring-edge":"hover:bg-panel-2")}>
      <span className="block truncate font-medium">{m.title}</span><span className="mt-1 block text-xs text-gray-400">{new Date(m.started).toLocaleString("zh-CN",{hour12:false})} · {m.stopped?"已停录":"未结束"}</span></button>)}
     {!list.length&&<p className="text-sm text-gray-500">还没有会议。开始录音后会出现在这里。</p>}</div>
  </Card></aside>
  </main>
  {settings&&<div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/65 p-4 sm:p-12"><Card className="w-full max-w-2xl !rounded-2xl !p-6" ><form onSubmit={saveSettings} className="space-y-4" aria-label="模型和默认模板">
   <div className="flex items-center justify-between"><h2 className="text-xl font-semibold">模型与默认模板</h2><Button type="button" variant="ghost" onClick={()=>setSettings(null)}>关闭</Button></div>
   <p className="text-xs leading-5 text-gray-400">没有内置模型。填入接口后相关音频或文字才会送到该地址；留空可只录音。当前仅限本机。</p>
   <div className="grid gap-4 sm:grid-cols-2">
     <label className="text-sm text-gray-300">ASR 接口类型<Select value={settings.asrKind||"multipart"} onChange={v=>setSettings({...settings,asrKind:v as Settings["asrKind"]})} options={[{value:"multipart",label:"兼容音频转写（WAV multipart）"},{value:"bailian-audio",label:"阿里云百炼短音频 ASR"}]}/><input type="hidden" name="asrKind" value={settings.asrKind||"multipart"}/></label>
     <label className="text-sm text-gray-300">总结方式<Select value={settings.summaryKind||"chat"} onChange={v=>setSettings({...settings,summaryKind:v as Settings["summaryKind"]})} options={[{value:"chat",label:"兼容 Chat Completions"},{value:"bailian-app",label:"阿里云百炼应用"},{value:"bailian-managed",label:"阿里云百炼托管智能体"}]}/><input type="hidden" name="summaryKind" value={settings.summaryKind||"chat"}/></label>
   </div>
   {([["asrUrl","ASR 完整接口地址"],["asrModel","ASR 模型名（接口不要求时留空）"],["language","语言提示（可选）"],["summaryUrl","总结完整接口地址"],["summaryModel",settings.summaryKind==="bailian-managed"?"百炼智能体 ID":"总结模型名"]] as const).map(([k,label])=>
      <label key={k} className="block text-sm text-gray-300">{label}<Input name={k} className="mt-1" defaultValue={settings[k]||""} placeholder={k==="asrUrl"?(settings.asrKind==="bailian-audio"?"…/api/v1/services/aigc/multimodal-generation/generation":"…/v1/audio/transcriptions"):k==="summaryUrl"?(settings.summaryKind==="bailian-app"?"…/api/v1/apps/实际应用ID/completion":settings.summaryKind==="bailian-managed"?"…/api/v1/agentstudio":"…/v1/chat/completions"):undefined}/></label>)}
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

