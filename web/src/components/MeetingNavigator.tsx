import {useEffect,useLayoutEffect,useMemo,useRef,useState,type RefObject} from "react";
import {createPortal} from "react-dom";
import {Action,Glyph} from "./ListeningControls";
import {tr} from "../lib/listening-locale";

type Line={at:number;text:string};
const stamp=(ms:number)=>new Date(ms).toISOString().slice(ms<3600000?14:11,19);
const motion=()=>!matchMedia("(prefers-reduced-motion: reduce)").matches;
export function locate(row:HTMLElement){
 row.scrollIntoView({block:"center",behavior:"instant"});
 row.classList.add("lt-located");
 window.setTimeout(()=>row.classList.remove("lt-located"),motion()?1550:2200);
}

// Keep marks private to this account on this device. Re-anchor a saved time if
// the final ASR pass changes the line boundaries. Never persist the transcript.
function read(key:string):number[]{
 try{
  const entries:unknown=JSON.parse(localStorage.getItem(key)??"[]");
  return Array.isArray(entries)?entries.filter(n=>Number.isFinite(n)&&n>=0):[];
 }catch{return []}
}
function closest(lines:Line[],at:number){
 let left=0,right=lines.length;
 while(left<right){const i=(left+right)>>1;if(lines[i].at<at)left=i+1;else right=i}
 const a=lines[left-1],b=lines[left];
 return !a?b:!b||at-a.at<=b.at-at?a:b;
}
export function useHighlights(owner:string,id:string|undefined,lines:Line[]|undefined,notice:(s:string)=>void){
 const key="lingting.marks.v1."+owner+"."+id;
 const [revision,update]=useState(0);
 const times=useMemo(()=>id?read(key):[],[id,key,revision]);
 useEffect(()=>{
  const sync=(e:StorageEvent)=>{if(e.key===key)update(v=>v+1)};
  window.addEventListener("storage",sync);return ()=>window.removeEventListener("storage",sync);
 },[key]);
 const marks=useMemo(()=>times.map(at=>{
   const line=closest(lines??[],at);
   return {at,line:line&&Math.abs(line.at-at)<=30000?line:undefined};
 }),[times,lines]);
 const active=useMemo(()=>new Set(marks.map(m=>m.line?.at)),[marks]);
 function toggle(at:number,remove=false){
  if(!id)return;
  const target=remove?at:marks.find(m=>m.line?.at===at)?.at;
  const existing=read(key);
  const next=target!==undefined?existing.filter(t=>t!==target):[...new Set([...existing,at])].sort((a,b)=>a-b);
  try{
   if(next.length)localStorage.setItem(key,JSON.stringify(next));else localStorage.removeItem(key);
   update(v=>v+1);
   if(!remove)notice(target===undefined?tr("已标为重点")+" · "+stamp(at):tr("已取消标记"));
  }catch{notice(tr("此设备无法保存标记"));}
 }
 return {marks,active,toggle};
}
type BookmarkState=ReturnType<typeof useHighlights>;
export function HighlightMenu({state,jump,current}:{state:BookmarkState;jump:(at:number)=>void;current?:()=>number|undefined}){
 const box=useRef<HTMLDialogElement>(null);
 const label=tr("本场重点")+(state.marks.length?" · "+state.marks.length:"");
 const [at,setAt]=useState<number>();
 return <>
   <Action icon="bookmark" className={"lt-saved"+(state.marks.length?" filled":"")} label={label} aria-haspopup="dialog"
     onClick={()=>{setAt(current?.());box.current?.showModal()}}/>
   <dialog ref={box} className="lt-config lt-bookmarks" aria-label={tr("本场重点")} onClick={e=>{if(e.target===box.current)box.current.close()}}>
    <section>
     <header><h2>{tr("本场重点")}</h2><Action icon="close" label={tr("关闭")} onClick={()=>box.current?.close()}/></header>
     {at!==undefined&&!state.active.has(at)&&<button className="lt-mark-now" onClick={()=>state.toggle(at)}><Glyph icon="bookmark"/>{tr("标记当前原文")} · {stamp(at)} <kbd>M</kbd></button>}
     {state.marks.length===0?<p>{tr("在原文旁点书签，随时回到这句话。")}</p>:state.marks.map(m=>
       <div className="lt-mark-item" key={m.at}>
         <button disabled={!m.line} onClick={()=>{box.current?.close();jump(m.line?.at??m.at)}}><time>{stamp(m.at)}</time><span>{m.line?.text??tr("未找到该时刻的原文")}</span></button>
         <Action icon="close" label={tr("取消标记")+" "+stamp(m.at)} onClick={()=>state.toggle(m.at,true)}/>
       </div>)}
     <small>{tr("仅在此设备保存时间点")}</small>
    </section>
   </dialog>
 </>
}

// Only move the reading position when a new line starts. Scrolling or
// selecting text hands control back to the reader until they opt back in.
type ElementRef<T>=RefObject<T|null>;
export function useReadAlong(player:ElementRef<HTMLAudioElement>,pane:ElementRef<HTMLDivElement>,id:string|undefined,view:string,enabled:boolean,offset:number,count:number){
 const [following,setFollowing]=useState(true);
 const row=useRef<HTMLElement|null>(null);
 const refresh=useRef<()=>void>(()=>{});
 useEffect(()=>setFollowing(true),[id]);
 useLayoutEffect(()=>{
   const audio=player.current,container=pane.current;
   if(!audio||!container||!enabled)return;
   // Active cues are visual only. Avoid announcing a new sentence every few seconds.
   const rows=Array.from(container.querySelectorAll<HTMLElement>("[data-cue]"));
   if(!rows.length)return;
   const cues=rows.map(el=>Number(el.dataset.cue));
   let previous=-2;
   const paint=(force=false)=>{
     const at=audio.currentTime*1000+offset;
     let a=0,b=cues.length;
     while(a<b){const m=(a+b)>>1;if(cues[m]<=at)a=m+1;else b=m}
     const index=a-1;
     if(!force&&index===previous)return;
     previous=index;
     row.current?.removeAttribute("data-playing");
     row.current=rows[index]??null;
     const next=row.current;
     if(!next)return;
     next.dataset.playing="true";
     if(!following||audio.paused&&!force)return;
     const r=next.getBoundingClientRect(),p=container.getBoundingClientRect();
     if(r.top<p.top+6||r.bottom>p.bottom-14){
       container.scrollTo({top:container.scrollTop+r.top-p.top-Math.min(90,p.height*.24),
         behavior:motion()&&Math.abs(r.top-p.top)<p.height?"smooth":"instant"});
     }
   };
   const tick=()=>paint(),seek=()=>paint(true);
   const stop=()=>{if(!audio.paused)setFollowing(false)};
   const keys=(e:KeyboardEvent)=>{if(["PageUp","PageDown","Home","End","ArrowUp","ArrowDown"," "].includes(e.key))stop()};
   refresh.current=seek;
   paint(!audio.paused);
   audio.addEventListener("timeupdate",tick);
   audio.addEventListener("seeked",seek);
   audio.addEventListener("play",seek);
   container.addEventListener("wheel",stop,{passive:true});
   container.addEventListener("pointerdown",stop);
   container.addEventListener("keydown",keys);
   return ()=>{
     audio.removeEventListener("timeupdate",tick);
     audio.removeEventListener("seeked",seek);
     audio.removeEventListener("play",seek);
     container.removeEventListener("wheel",stop);container.removeEventListener("pointerdown",stop);container.removeEventListener("keydown",keys);
     row.current?.removeAttribute("data-playing");row.current=null;
     refresh.current=()=>{};
   };
 },[player,pane,id,view,enabled,offset,count,following]);
 return {following,stop:()=>setFollowing(false),resume:()=>{setFollowing(true);requestAnimationFrame(()=>refresh.current())}};
}

export function useTabIndicator(mode:string,label:string,shown:boolean){
 const bar=useRef<HTMLDivElement>(null);
 useLayoutEffect(()=>{
   const el=bar.current,button=el?.querySelector<HTMLElement>('[aria-selected="true"]');
   if(!el||!button||!shown)return;
   const measure=()=>{
     el.style.setProperty("--line-width",button.offsetWidth+"px");
     el.style.setProperty("--line-x",button.offsetLeft+"px");
     const right=button.offsetLeft+button.offsetWidth;
     if(button.offsetLeft<el.scrollLeft)el.scrollLeft=button.offsetLeft;
     else if(right>el.scrollLeft+el.clientWidth)el.scrollLeft=right-el.clientWidth;
   };
   measure();
   const watcher=new ResizeObserver(measure);watcher.observe(el);
   for(const child of el.children)watcher.observe(child);
   return ()=>watcher.disconnect();
 },[mode,label,shown]);
 return bar;
}

type SelectionInfo={key?:string;text:string;x:number;y:number};
export function PassageTools({pane,copy,ask,polish}:{polish?:(key:string)=>void;pane:ElementRef<HTMLDivElement>;copy:(text:string)=>void;ask?:(text:string)=>void}){
 const [selection,show]=useState<SelectionInfo|null>(null);
 const toolbar=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  let timer=0;
  const clear=()=>{clearTimeout(timer);show(null)};
  const read=()=>{
    clearTimeout(timer);
    timer=window.setTimeout(()=>{
      const range=getSelection();
      if(!range||range.isCollapsed||!range.rangeCount||!pane.current?.contains(range.anchorNode)||!pane.current?.contains(range.focusNode))return clear();
      const target=range.getRangeAt(0),rect=target.getBoundingClientRect();
      const parent=target.commonAncestorContainer;
      const el=parent instanceof Element?parent:parent.parentElement;
      if(!el?.closest(".ears-transcript,.meeting-summary-doc,.lt-clean,.lt-chapters")||!rect.height)return clear();
      const text=range.toString().trim();
      if(!text||text.length>1500)return clear();
      const frame=pane.current.getBoundingClientRect();
      const y=rect.top>frame.top+48?rect.top-46:rect.bottom+8;
      if(y<frame.top||y+40>frame.bottom)return clear();
      show({key:el.closest<HTMLElement>("[data-line-key]")?.dataset.lineKey,text,x:Math.min(innerWidth-125,Math.max(125,rect.left+rect.width/2)),y});
    },160);
  };
  const escape=(e:KeyboardEvent)=>{if(e.key==="Escape")clear()};
  const outside=(e:PointerEvent)=>{if(!toolbar.current?.contains(e.target as Node))clear()};
  document.addEventListener("selectionchange",read);
  document.addEventListener("pointerdown",outside);
  document.addEventListener("keydown",escape);
  document.addEventListener("scroll",clear,true);
  window.addEventListener("resize",clear);
  return ()=>{
    clearTimeout(timer);
    document.removeEventListener("selectionchange",read);
    document.removeEventListener("pointerdown",outside);
    document.removeEventListener("keydown",escape);
    document.removeEventListener("scroll",clear,true);
    window.removeEventListener("resize",clear);
  };
 },[pane]);
 if(!selection)return null;
 function useText(action:(text:string)=>void){
   if(!selection)return;
   action(selection.text);getSelection()?.removeAllRanges();show(null);
 }
 return createPortal(<div className="lt-selection" ref={toolbar} role="group" aria-label={tr("选中文本")} style={{left:selection.x,top:selection.y}} onMouseDown={e=>e.preventDefault()}>
   <button onClick={()=>useText(copy)} aria-label={tr("复制")} data-hint={tr("复制")}><Glyph icon="copy"/></button>
   {polish&&selection?.key&&<button onClick={()=>useText(()=>polish(selection.key!))}><Glyph icon="edit"/>{tr("单句润色")}</button>}
   {ask&&<button onClick={()=>useText(ask)}><Glyph icon="chat"/>{tr("追问")}</button>}
 </div>,document.body);
}
