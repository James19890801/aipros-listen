import {tr} from "../lib/listening-locale";
import {useEffect,useRef,useState} from "react";
import {Button,Card} from "./ui";
import {openMeetingCapture,type MeetingCapture} from "../lib/recorder/meeting-capture";
import {PcmRecorder} from "../lib/recorder/pcm-recorder";

function wav(parts:Blob[]){
 const n=parts.reduce((sum,b)=>sum+b.size,0), h=new ArrayBuffer(44), v=new DataView(h);
 const tag=(i:number,s:string)=>[...s].forEach((c,j)=>v.setUint8(i+j,c.charCodeAt(0)));
 tag(0,"RIFF");v.setUint32(4,n+36,true);tag(8,"WAVE");tag(12,"fmt ");v.setUint32(16,16,true);
 v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,16000,true);v.setUint32(28,32000,true);
 v.setUint16(32,2,true);v.setUint16(34,16,true);tag(36,"data");v.setUint32(40,n,true);
 return new Blob([h,...parts],{type:"audio/wav"});
}
type Capture={mic:MeetingCapture;rec:PcmRecorder;timer?:ReturnType<typeof setTimeout>;release:()=>void};
export function MicPreflight({deviceId,onClose}:{deviceId:string;onClose:()=>void}){
 const [phase,setPhase]=useState<"idle"|"recording"|"busy">("idle");
 const [level,setLevel]=useState<"none"|"quiet"|"sound"|"loud">("none");
 const [url,setUrl]=useState("");
 const [error,setError]=useState("");
 const [micLabel,setMicLabel]=useState("");
 const state=useRef<Capture|null>(null), urlRef=useRef(""), mounted=useRef(false), go=useRef(false);
 function releaseAll(){
   const s=state.current;state.current=null;
   if(s){clearTimeout(s.timer);s.rec.stop();s.mic.close();s.release();}
 }
 function discard(){
   if(urlRef.current){URL.revokeObjectURL(urlRef.current);urlRef.current="";}
 }
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;releaseAll();discard();};},[]);
 async function start(){
  if(go.current)return;
  go.current=true;discard();setUrl("");setError("");setPhase("busy");setLevel("none");
  let mic:MeetingCapture|undefined, release:(()=>void)|undefined;
  try{
    if(!navigator.locks)throw Error(tr("请用桌面 Chrome 或 Edge 试录。"));
    release=await new Promise<()=>void>((resolve,reject)=>{
      navigator.locks.request("tributary-microphone",{ifAvailable:true},lock=>{
        if(!lock){reject(Error(tr("另一场录音正在用麦克风。")));return;}
        return new Promise<void>(done=>resolve(done));
      }).catch(reject);
    });
    if(!mounted.current){release();return;}
    mic=await openMeetingCapture(deviceId);
    if(!mounted.current){mic.close();release();return;}
    const rec=new PcmRecorder(mic.stream,true);
    const parts:Blob[]=[];
    rec.onlevel=(rms,peak)=>{
      if(mounted.current)setLevel(peak>0.98?"loud":rms>0.002?"sound":"quiet");
    };
    rec.onchunk=c=>parts.push(c.data);
    const active={mic,rec,release} as Capture;state.current=active;
    setMicLabel(mic.micLabel);
    await rec.start();
    if(!mounted.current||state.current!==active)return;
    setPhase("recording");
    active.timer=setTimeout(()=>{
      releaseAll();go.current=false;
      if(!mounted.current)return;
      if(!parts.length){setError(tr("没有采到音频，请检查麦克风权限或输入设备。"));setPhase("idle");return;}
      const next=URL.createObjectURL(wav(parts));urlRef.current=next;
      setUrl(next);setPhase("idle");
    },6000);
  }catch(e){
    if(state.current)releaseAll();else{mic?.close();release?.();}
    go.current=false;
    if(mounted.current){setError(e instanceof Error?e.message:tr("未能打开麦克风。"));setPhase("idle");}
  }
 }
 return <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/65 p-4 sm:p-12">
   <Card className="w-full max-w-lg !rounded-2xl !p-6">
     <section role="dialog" aria-modal="true" aria-label={tr("麦克风试录")} className="space-y-4">
       <div className="flex items-center justify-between gap-3"><h2 className="text-xl font-semibold">{tr("麦克风试录")}</h2><Button type="button" variant="ghost" onClick={onClose}>{tr("关闭")}</Button></div>
       <p className="text-sm leading-6 text-gray-300">{tr("试录 6 秒，先说一句，再放一句网页语音。戴耳机时，网页声音不会从扬声器进麦克风。")}</p>
       <p className="text-xs text-gray-400">{tr("只在此页临时回放，不上传、不转写、不进入会议记录；关闭即清除。")}</p>
       {micLabel&&<p className="text-xs text-gray-400">{tr("输入：")}{micLabel}</p>}
       {phase!=="idle"&&<p role="status" className="text-sm text-gray-200">{phase==="busy"?tr("正在打开麦克风…"):level==="loud"?tr("声音可能太响，请降低扬声器音量。"):level==="sound"?tr("检测到声音，正在试录…"):level==="quiet"?tr("暂未检测到有效声音，请说一句。"):tr("正在试录…")}</p>}
       {error&&<p role="alert" className="text-sm text-rec">{error}</p>}
       {url&&<div className="space-y-2"><p className="text-xs text-gray-300">{tr("回放确认自己和外放两句都清楚。")}</p><audio aria-label={tr("试录回放")} controls src={url} className="w-full"/></div>}
       <Button type="button" disabled={phase!=="idle"} onClick={()=>void start()}>{url?tr("重新试录"):tr("开始试录 6 秒")}</Button>
     </section>
   </Card>
 </div>;
}
