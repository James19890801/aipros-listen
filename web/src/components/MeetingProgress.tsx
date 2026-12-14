import {tr, progressLabel} from "../lib/listening-locale";
import {Glyph} from "./ListeningControls";

type State={
 summaryState:string;summaryConfigured:boolean;asrConfigured:boolean;writing?:string;
 pendingAudio:number;error:string|null;asrError?:string;autoRetry?:boolean;
 tracks?:{uploaded:number;finalized?:number}[];
 archive?:{status:string;error?:string|null};finalPass?:{status:string;error?:string|null};
 rebuild?:{status:string;processed:number;total:number;error?:string|null};
 lines:{at:number;text:string}[];
};
export type Recovery="archive"|"transcribe"|"retry"|"settings"|"segments";
type Step={index:number;title:string;problem?:string;action?:Recovery};

// The final transcript can replace live text. Never infer readiness from elapsed time.
export function noteStep(d:State,waiting:boolean):Step|null {
 const pass=d.finalPass?.status;
 if(d.pendingAudio)return {index:0,title:tr("等待音频保存")};
 if(d.archive?.status==="failed"&&pass&&pass!=="ready")return {index:0,title:tr("录音未能封存"),problem:d.archive.error||tr("录音未能封存"),action:"archive"};
 if(pass==="waiting_archive"||pass==="draft")return {index:0,title:tr("正在保存录音")};
 if(d.rebuild?.status==="running"||pass==="running"){
   const r=d.rebuild;
   return {index:1,title:tr("正在核对原文")+(r?.total?" · "+r.processed+"/"+r.total:"")};
 }
 if(pass==="failed")return {index:1,title:tr("原文未定稿"),problem:d.finalPass?.error||d.rebuild?.error||tr("原文未定稿"),action:"transcribe"};
 if(d.summaryState==="ready")return null;
 if(d.asrError&&waiting&&!d.autoRetry)return {index:1,title:tr("原文未定稿"),problem:d.asrError,action:"segments"};
 if(!d.asrConfigured&&!d.lines.length)return {index:1,title:tr("原文未定稿"),problem:tr("请先配置 ASR"),action:"settings"};
 if(waiting){
   const done=d.tracks?.reduce((n,t)=>n+(t.finalized??0),0)??0;
   const total=d.tracks?.reduce((n,t)=>n+t.uploaded,0)??0;
   const title=d.autoRetry?tr("正在自动补转"):tr("正在补齐原文");
   return {index:1,title:title+(total?" · "+Math.floor(100*done/total)+"%":"")};
 }
 if(!d.summaryConfigured)return {index:2,title:tr("纪要暂未生成"),problem:tr("请配置总结模型"),action:"settings"};
 if(d.summaryState==="failed"){
   if(!d.lines.length)return {index:1,title:tr("没有识别到语音"),problem:tr("请先回听，确认有声音后再转写。"),action:"transcribe"};
   return {index:2,title:tr("纪要暂未生成"),problem:d.error||tr("生成失败"),action:"retry"};
 }
 if(d.writing?.startsWith("整理逐字稿"))return {index:1,title:progressLabel(d.writing)};
 return {index:2,title:d.writing?progressLabel(d.writing.replace(/^并行生成/,tr("正在生成纪要"))):d.summaryState==="pending_remote"?tr("正在等待总结结果"):tr("正在生成纪要")};
}

type Excerpt={at:number;text:string};
type Props={step:Step;lines:Excerpt[];marked:Set<number|undefined>;read:()=>void;jump:(at:number)=>void;
 recover:(action:Recovery)=>void;busy:boolean;previous:boolean;stamp:(ms:number)=>string};

export function MeetingProgress({step,lines,marked,read,jump,recover,busy,previous,stamp}:Props){
 const stages=[tr("保存录音"),tr("整理原文"),tr("生成纪要")];
 const labels={retry:tr("重新生成纪要"),archive:tr("重新封存"),segments:tr("补转失败段"),settings:tr("模型与转写设置"),transcribe:tr("从录音重新转写")};
 const highlights=lines.filter(l=>marked.has(l.at));
 const sample=(highlights.length?highlights:lines).slice(-2);
 const action=step.action;
 return <section className="lt-progress-panel" aria-label={tr("纪要进度")}>
  <div className="lt-milestones" data-error={!!step.problem}>
    {stages.map((s,i)=><span key={s} aria-current={i===step.index?"step":undefined} data-done={i<step.index}><i/>{s}</span>)}
  </div>
  <div className="lt-stage-row">
    <div role={step.problem?"alert":"status"}>
      <h2>{step.title}</h2>
      {step.problem&&step.problem!==step.title&&<p>{step.problem}</p>}
      {!step.problem&&!previous&&<p>{tr("完成后自动显示，可以先去看其他会议。")}</p>}
    </div>
    <div className="lt-stage-actions">
      {action&&<button disabled={busy} onClick={()=>recover(action)}>{busy?tr("正在处理…"):labels[action]}</button>}
      {!!lines.length&&<button onClick={read}>{tr("查看原文")}<Glyph icon="next"/></button>}
    </div>
  </div>
  {!previous&&sample.length>0&&<div className="lt-samples">
    <h3>{highlights.length?tr("本场重点"):tr("最近的原文")}</h3>
    {sample.map((line,i)=><button key={i} onClick={()=>jump(line.at)}><time>{stamp(line.at)}</time><span>{line.text}</span><Glyph icon="next"/></button>)}
  </div>}
 </section>;
}
