import {useLayoutEffect,useRef,useState} from "react";
import {api,ApiError} from "../lib/api";
import {language,tr} from "../lib/listening-locale";
import {chunkStore} from "../lib/recorder/chunk-store";

export type HistoryTarget={item:{id:string;title:string;started:number};trigger:HTMLButtonElement;x:number;y:number};
export async function clearMeetingCache(owner:string,id:string){
 const resume="lingting.resume.v1."+owner;
 localStorage.removeItem("lingting.marks.v1."+owner+"."+id);
 if(JSON.parse(localStorage.getItem(resume)||"{}")?.id===id)localStorage.removeItem(resume);
 if(JSON.parse(localStorage.getItem("lingting.lastRail")||"[]")?.[0]===id)localStorage.removeItem("lingting.lastRail");
 for(const track of await chunkStore.listTracks()){
   if(track.recordingId===id)await chunkStore.deleteTrack(track.localId);
 }
}

export function HistoryDelete({target,close,removed}:{target:HistoryTarget;close:()=>void;removed:(id:string,pending:boolean)=>void}){
 const {item,trigger,x,y}=target;
 const menu=useRef<HTMLDivElement>(null),dialog=useRef<HTMLDialogElement>(null);
 const [confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState("");
 useLayoutEffect(()=>{
   if(confirm){
     const el=dialog.current!;
     el.showModal();
     el.querySelector("button")?.focus();
     return ()=>el.close();
   }
   const el=menu.current!;
   el.style.left=Math.max(8,Math.min(x,innerWidth-el.offsetWidth-8))+"px";
   el.style.top=Math.max(8,Math.min(y,innerHeight-el.offsetHeight-8))+"px";
   el.querySelector("button")?.focus({preventScroll:true});
   const dismiss=()=>close();
   const outside=(e:Event)=>{if(!el.contains(e.target as Node))dismiss();};
   document.addEventListener("pointerdown",outside,true);
   document.addEventListener("scroll",dismiss,true);
   window.addEventListener("resize",dismiss);
   window.addEventListener("blur",dismiss);
   return ()=>{
     document.removeEventListener("pointerdown",outside,true);
     document.removeEventListener("scroll",dismiss,true);
     window.removeEventListener("resize",dismiss);
     window.removeEventListener("blur",dismiss);
   };
 },[target,confirm,close,x,y]);
 function cancel(){
   if(busy)return;
   dialog.current?.close();close();trigger.focus({preventScroll:true});
 }
 async function remove(){
   if(busy)return;
   setBusy(true);setError("");
   try{
     const result=await api<{deleted:boolean;cleanupPending:boolean}>("/api/local/meetings/"+item.id,{
       method:"DELETE",body:{confirm:item.id,started:item.started},timeout:30000
     });
     if(!result.deleted)throw Error();
     removed(item.id,result.cleanupPending);
   }catch(e){
     setBusy(false);
     setError(e instanceof ApiError&&e.status===409?tr("会议正在处理或包含共享录音，暂时无法删除。"):
       e instanceof ApiError&&e.status===404?tr("找不到这场会议，请刷新列表。"):tr("未能确认删除结果，请检查本机服务后重试。"));
   }
 }
 if(!confirm)return <div ref={menu} className="lt-delete-menu" role="menu" aria-label={tr("会议操作")}
   onContextMenu={e=>e.preventDefault()} onKeyDown={e=>{
     if(e.key==="Escape"||e.key==="Tab"){e.preventDefault();e.stopPropagation();cancel();}
   }}>
   <button role="menuitem" type="button" onClick={()=>setConfirm(true)}>
     <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
       <path d="M3.5 6.5h17M9 6.5V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2.5M6 6.5l.9 13a1.6 1.6 0 0 0 1.6 1.5h7a1.6 1.6 0 0 0 1.6-1.5l.9-13M10 10.5v6.4m4-6.4v6.4"/>
     </svg>{tr("删除会议…")}
   </button>
 </div>;
 return <dialog ref={dialog} className="lt-delete-dialog" aria-labelledby="lt-delete-title" aria-describedby="lt-delete-name lt-delete-scope"
   onCancel={e=>{e.preventDefault();cancel();}} onClick={e=>{if(e.target===e.currentTarget)cancel();}}>
   <div>
    <h2 id="lt-delete-title">{tr("永久删除这场会议？")}</h2>
    <div id="lt-delete-name"><strong>{item.title}</strong>
      <time>{new Date(item.started).toLocaleString(language(),{dateStyle:"medium",timeStyle:"short"})}</time>
    </div>
    <p id="lt-delete-scope">{tr("本机录音、原文、纪要、标记、问答、脉络和跟进记录将一并删除，无法恢复。备份和另存的文件不受影响。")}</p>
    {error&&<p role="alert">{error}</p>}
    <footer>
     <button type="button" onClick={cancel} disabled={busy}>{tr("取消")}</button>
     <button type="button" className="lt-delete-confirm" onClick={()=>void remove()} disabled={busy}>{busy?tr("正在删除…"):tr("永久删除")}</button>
    </footer>
   </div>
 </dialog>;
}
