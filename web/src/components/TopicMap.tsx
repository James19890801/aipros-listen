import {readMeeting} from "../lib/meeting-reads";
import {useLayoutEffect,type ReactNode,useEffect,useState,useRef} from "react";
import {api} from "../lib/api";
import {tr} from "../lib/listening-locale";
import {Glyph} from "./ListeningControls";
import {copyMeetingText} from "./MeetingSummary";

type Topic={name:string;detail:string;at:number;question:string;parent:string;relation:string};
type Graph={title:string;topics:Topic[]};
export type Chapters={title:string;at:number;summary:string}[];
export type MapResponse={graph?:Graph;pending?:boolean;failed?:boolean;available?:boolean;polish?:boolean;updated?:number};
const stamp=(at:number)=>new Date(at).toISOString().slice(at>=3600000?11:14,19);
export function useTopicMap(id:string|undefined,live:boolean,enabled:boolean){
 const [state,setState]=useState<MapResponse&{id?:string}>({});
 useEffect(()=>{
   if(!id)return;
   return readMeeting<MapResponse>("/api/local/meetings/"+id+"/map",result=>{
     setState({...result,id});
     if(result.pending)return 3000;
     if(live&&enabled)return 7000;
   },()=>setState(old=>old.id===id?{...old,pending:false,failed:true}:{id,failed:true}));
 },[id,live,enabled]);
 return state.id===id?state:{};
}
type Choice={name:string;at:number};
type MapProps={data:MapResponse;chapters?:Chapters;feed:{at:number;text:string}[];live:boolean;enabled:boolean;busy:boolean;
 jump:(at:number)=>void;ask:(text:string)=>void;choice?:Choice;choose:(topic?:Choice)=>void};
export function TopicMap({data,chapters,feed,live,enabled,busy,jump,ask,choice,choose}:MapProps){
 const tree=useRef<HTMLDivElement>(null);
 const reading=useRef<HTMLElement>(null);
 const back=useRef<HTMLButtonElement>(null);
 const [drill,setDrill]=useState(false);
 const fallback=chapters?.length?chapters.map(c=>({at:c.at,name:c.title,detail:c.summary})):
   feed.slice(-6).map(i=>({at:i.at,name:i.text.split(/[，。；：]/)[0].slice(0,18)||i.text.slice(0,18),detail:i.text}));
 const graph=data.graph??{title:chapters?.length?tr("章节脉络"):tr("洞察时间线"),topics:fallback.map(t=>({...t,parent:"",relation:"",question:""}))};
 const topics=graph.topics;
 const open=topics.filter(t=>t.question);
 // The agent returns tree order, not chronology. Questions are a separate navigation target.
 const latest=topics.reduce<Topic|undefined>((last,t)=>!last||t.at>=last.at?t:last,undefined);
 const pinned=choice&&(topics.find(t=>t.name===choice.name&&t.at===choice.at)??
   topics.find(t=>t.name===choice.name)??topics.find(t=>t.at===choice.at));
 const follow=live&&enabled;
 const current=pinned??(follow?latest:open[0]??topics[0]);
 useEffect(()=>{if(choice&&!pinned&&topics.length)choose()},[choice,pinned,topics.length,choose]);
 const retrying=data.failed&&follow&&!data.pending;
 const status=retrying?tr("更新未完成，稍后自动重试"):data.pending?tr("正在更新地图"):"";
 // Keep the navigator independent of the transcript and the reading pane.
 function reveal(focus=false){
   const box=tree.current,el=box?.querySelector<HTMLElement>('[aria-pressed=true]');
   if(!el||!box)return;
   if(focus)el.focus({preventScroll:true});
   const b=box.getBoundingClientRect(),r=el.getBoundingClientRect();
   if(r.top<b.top||r.bottom>b.bottom)box.scrollTop+=r.top-b.top-(b.height-r.height)/2;
 }
 // Keep the reading surface mounted through polling and timestamp revisions.
 useLayoutEffect(()=>{if(reading.current)reading.current.scrollTop=0},[current?.name]);
 useLayoutEffect(()=>{reveal()},[current?.name,current?.at,drill]);
 function pick(t:Topic){
   choose(follow&&t===latest?undefined:{name:t.name,at:t.at});setDrill(true);
   requestAnimationFrame(()=>{
     if(back.current?.offsetHeight)back.current.focus({preventScroll:true});
     else reveal();
   });
 }
 function showTree(){
   setDrill(false);
   requestAnimationFrame(()=>reveal(true));
 }
 // Keep siblings together even if the model emitted a child later in the list.
 const branches=new Map<string,Topic[]>();
 const seen=new Set<string>();
 for(const t of topics){
   const parent=t.parent&&seen.has(t.parent)?t.parent:"";
   if(!branches.has(parent))branches.set(parent,[]);
   branches.get(parent)!.push(t);seen.add(t.name);
 }
 function renderNodes(parent:string,depth:number):ReactNode{
   return branches.get(parent)?.map((t,i)=><li key={t.name+"-"+i}>
     <button aria-pressed={t===current} title={t.name} onClick={()=>pick(t)}>
       <span>{t.name}</span>
       {follow&&t===latest&&<em key={t.at} className="lm-new">{tr("最新")}</em>}
       {t.question&&<i aria-label={tr("待澄清")}>?</i>}
       <Glyph icon="next"/>
     </button>
     {depth<7&&t.name&&branches.has(t.name)&&<ul>{renderNodes(t.name,depth+1)}</ul>}
   </li>);
 }
 const source=current?tr("查看原文")+" · "+stamp(current.at):"";
 return <div className="lt-map" aria-label={tr("会议脉络")} data-drill={drill&&!!current}
    onKeyDown={e=>{
     if(e.key==="Escape"&&back.current?.offsetHeight){e.preventDefault();e.stopPropagation();showTree()}
    }}>
    <div className="lm-meta">
      <strong title={graph.title}>{graph.title}</strong>
      {status&&<span role="status" className="lm-state" data-failed={!!retrying} title={status} aria-label={status}>{retrying?tr("待重试"):null}</span>}
      {follow&&pinned&&<button className="lm-resume" onClick={()=>{choose();setDrill(false);requestAnimationFrame(()=>reveal(true))}}><Glyph icon="follow"/>{tr("回到最新")}</button>}
      {current&&open.length>0&&<button className="lm-open" data-hint={open.length>1?tr("下一条待澄清"):tr("待澄清")}
        onClick={()=>pick(open[(open.indexOf(current)+1)%open.length])}>{tr("待澄清")} {open.length}{open.length>1&&<Glyph icon="next"/>}</button>}
    </div>
    {!current?<p className="lt-wait">{status||(live?(enabled?tr("有新讨论后，话题会在这里展开。"):tr("可在设置中开启实时洞察。")):tr("没有可用的章节或洞察。"))}</p>:<>
     <div className="lm-tree" ref={tree} role="group" aria-label={graph.title}
        onKeyDown={e=>{
          if(!["ArrowDown","ArrowUp","Home","End"].includes(e.key))return;
          const buttons=[...e.currentTarget.querySelectorAll("button")];
          const i=buttons.indexOf(document.activeElement as HTMLButtonElement);
          if(i<0)return;
          e.preventDefault();
          const target=e.key==="Home"?0:e.key==="End"?buttons.length-1:i+(e.key==="ArrowUp"?-1:1);
          buttons[Math.min(buttons.length-1,Math.max(0,target))]?.focus();
        }}>
       <ul>{renderNodes("",0)}</ul>
     </div>
     <div className="lm-reading">
       <button ref={back} className="lm-back" onClick={showTree}><Glyph icon="prev"/>{tr("返回脉络")}</button>
       <article className="lm-detail" ref={reading} tabIndex={0} aria-label={current.name}>
         {current.parent&&<small>{current.parent}{current.relation&&" · "+current.relation}</small>}
         <h3 aria-live="polite">{current.name}</h3>
         {current.question&&<div className="lm-question"><b>{tr("待澄清")}</b>{current.question}</div>}
         <p>{current.detail}</p>
       </article>
       <footer>
          <button onClick={()=>jump(current.at)} aria-label={source} data-hint={source}><Glyph icon="follow"/>{tr("查看原文")}</button>
          <button disabled={busy} onClick={()=>ask(current.name+" · "+(current.question||tr("围绕这个话题，说明结论、分歧和下一步。")))}><Glyph icon="chat"/>{tr("追问")}</button>
       </footer>
     </div>
    </>}
 </div>;
}
export function PolishLine({id,line,close,notice}:{id:string;line:{key:string;text:string};close:()=>void;notice:(s:string)=>void}){
 const ref=useRef<HTMLDialogElement>(null);
 const [result,setResult]=useState("");
 const [error,setError]=useState("");
 const [retry,setRetry]=useState(0);
 useEffect(()=>{
   const box=ref.current;box?.showModal();return ()=>box?.close();
 },[]);
 useEffect(()=>{
   let active=true;
   // Defer to avoid a second inference during Strict Mode mount checks.
   const timer=setTimeout(async()=>{
     try{
       const response=await api<{source:string;text:string}>("/api/local/meetings/"+id+"/polish",{body:{key:line.key},timeout:135000});
       if(!active)return;
       if(response.source!==line.text)setError(tr("这条原文已经更新，请重新选择。"));
       else setResult(response.text);
     }catch{if(active)setError(tr("本次未能润色，请再试一次。"))}
   },0);
   return ()=>{active=false;clearTimeout(timer)};
 },[id,line,retry]);
 return <dialog ref={ref} className="lt-config lm-polish" onCancel={close} onClick={e=>{if(e.target===ref.current)close()}} aria-label={tr("单句润色")}>
  <section><header><h2>{tr("单句润色")}</h2><button onClick={close} aria-label={tr("关闭")}><Glyph icon="close"/></button></header>
    <small>{tr("原句")}</small><p>{line.text}</p>
    <small>{tr("润色建议")}</small>
    <p role="status">{error||(!result?tr("正在结合前后文整理…"):result===line.text?tr("不需要修改"):result)}</p>
    <footer><span>{tr("只调整表达，原文保持不变。")}</span>
     {error?<button onClick={()=>{setError("");setRetry(n=>n+1)}}>{tr("再试一次")}</button>:
     <button disabled={!result} onClick={async()=>{try{await copyMeetingText(result);close();notice(tr("已复制建议"));}catch{setError(tr("复制未成功，可选中文字后复制。"))}}}>{tr("复制建议")}</button>}
    </footer>
  </section>
 </dialog>;
}
