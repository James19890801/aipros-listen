import { randomUUID } from "node:crypto";

export const BAILIAN_STREAM_MODEL="qwen-audio-3.1-asr-flash-streaming";
export function bailianStreamURL(raw:string) {
 const u=new URL(raw);
 if(u.protocol!=="https:"||u.username||u.password||u.port||u.search||u.hash||
    !/^(?:dashscope(?:-intl)?|[a-z0-9-]+\.cn-beijing\.maas)\.aliyuncs\.com$/i.test(u.hostname))throw Error("无效的阿里云百炼流式地址");
 if(u.pathname!=="/api-ws/v1/inference")throw Error("无效的阿里云百炼流式接口路径");
 u.protocol="wss:";
 return u.href;
}
type Sentence={key:string;at:number;end:number;text:string;final:boolean};
type ProviderMessage={header?:{task_id?:string;event?:string};payload?:{output?:{sentence?:{sentence_id?:number;begin_time?:number;end_time?:number|null;text?:string;sentence_end?:boolean;heartbeat?:boolean}}}};
type NodeSocket=new (url:string,init:{headers:Record<string,string>})=>WebSocket;
export class BailianSpeechStream {
 readonly id=randomUUID();
 readonly sentences=new Map<string,Sentence>();
 readonly parts:{idx:number;from:number}[]=[];
 readonly born=Date.now();
 bytes=0;
 lastAudio=Date.now();
 closeSent=0;
 phase:"connecting"|"ready"|"finished"|"failed"="connecting";
 private readonly socket:WebSocket;
 constructor(url:string,key:string,readonly start:number,readonly at:number,language:string,onUpdate:()=>void,onText:()=>void=()=>{},terms:string[]=[]){
  this.socket=new (WebSocket as unknown as NodeSocket)(bailianStreamURL(url),{headers:{Authorization:"Bearer "+key}});
  const fail=()=>{if(this.phase!=="finished"){this.phase="failed";onUpdate();}};
  this.socket.addEventListener("error",fail);
  this.socket.addEventListener("close",fail);
  this.socket.addEventListener("open",()=>{
   const languages=[...new Set(language.split(/[,，\s]+/u).filter(v=>/^[a-z]{2,3}(?:-[a-zA-Z0-9]+)*$/.test(v)))];
   try{this.send("run-task",{task_group:"audio",task:"asr",function:"recognition",model:BAILIAN_STREAM_MODEL,
     parameters:{format:"pcm",sample_rate:16000,intermediate_result_enabled:true,...(languages.length?{language_hints:languages}:{})},input:terms.length?{context:[{role:"user",content:[{type:"input_text",text:"本次讨论的术语包括"+terms.join("、")+"。"}]}]}:{}});}
   catch{fail();}
  });
  this.socket.addEventListener("message",({data})=>{
   if(this.phase==="failed"||this.phase==="finished"||typeof data!=="string")return;
   let m:ProviderMessage;
   try{m=JSON.parse(data) as ProviderMessage;}catch{return fail();}
   if(m.header?.task_id!==this.id)return;
   switch(m.header.event){
    case "task-started":this.phase="ready";onUpdate();return;
    case "task-finished":if(!this.closeSent)return fail();this.phase="finished";onUpdate();return;
    case "task-failed":fail();return;
    case "result-generated":{
     const s=m.payload?.output?.sentence;
     if(!s||s.heartbeat||typeof s.text!=="string"||!s.text.trim())return;
     const t=Math.max(0,Math.min(this.bytes/32,Number(s.begin_time)||0));
     const end=Math.max(t,Math.min(this.bytes/32,Number(s.end_time)||t));
     const key=String(s.sentence_id??t);
     if(!this.sentences.get(key)?.final){
       this.sentences.set(key,{key,at:t,end,text:s.text.trim().slice(0,20000),final:s.sentence_end===true});
       onText();
     }
    }
   }
  });
 }
 get next(){return this.start+this.parts.length;}
 get buffered(){return this.socket.bufferedAmount;}
 get expired(){if(this.phase==="finished")return false;const n=Date.now();return (this.phase==="connecting"&&n-this.born>12000)||(!!this.closeSent&&n-this.closeSent>15000);}
 push(idx:number,raw:Buffer){
  if(this.phase!=="ready"||this.closeSent||idx!==this.next||!raw.length||raw.length%2)throw Error("无效的流式音频分片");
  this.parts.push({idx,from:this.bytes});
  this.bytes+=raw.length;this.lastAudio=Date.now();
  for(let i=0;i<raw.length;i+=3200)this.socket.send(new Uint8Array(raw.subarray(i,i+3200)));
 }
 finish(){if(this.closeSent||this.phase!=="ready")return;this.closeSent=Date.now();this.send("finish-task",{input:{}});}
 close(){this.phase="finished";try{this.socket.close();}catch{/* best effort */}}
 previews(){return [...this.sentences.values()].sort((a,b)=>a.at-b.at);}
 get atSentenceBoundary(){
  const last=this.previews().at(-1);
  return !!last?.final&&last.end>0&&this.bytes/32-last.end<1800;
 }
 rows(){
  if(this.phase!=="finished"||!this.closeSent||!this.parts.length)throw Error("流式识别未确认完成");
  // Never certify a window as silence when the recognizer only delivered partial text.
  if(this.previews().some(s=>!s.final))throw Error("存在尚未定稿的流式发言");
  // Index each sentence by its starting audio chunk. Empty leading ranges
  // preserve contiguous coverage even when the track begins in silence.
  const rows=new Map<number,{first:number;last:number;at:number;text:string}>();
  rows.set(this.start,{first:this.start,last:this.start,at:this.at,text:""});
  for(const s of this.previews().filter(v=>v.final)){
    const part=[...this.parts].reverse().find(p=>p.from<=s.at*32)??this.parts[0];
    const old=rows.get(part.idx);
    rows.set(part.idx,{first:part.idx,last:part.idx,at:old?.text?old.at:this.at+Math.round(s.at),text:old?.text?old.text+" "+s.text:s.text});
  }
  const result=[...rows.values()].sort((a,b)=>a.first-b.first);
  return result.map((r,i)=>({...r,last:(result[i+1]?.first??this.next)-1}));
 }
 private send(action:string,payload:object){
  this.socket.send(JSON.stringify({header:{action,task_id:this.id,streaming:"duplex"},payload}));
 }
}
