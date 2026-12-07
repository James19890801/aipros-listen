import {useEffect,useRef,useState} from "react";

export type MeetingAction={id:string;label:string;run:()=>void|Promise<void>;disabled?:boolean};

export function MeetingActions({actions,name,notice}:{actions:MeetingAction[];name:string;notice?:string}){
 const [open,setOpen]=useState(false), box=useRef<HTMLDivElement>(null), button=useRef<HTMLButtonElement>(null);
 const hover=useRef<number|undefined>(undefined);
 const pinned=useRef(false);
 function close(restore=false){window.clearTimeout(hover.current);pinned.current=false;setOpen(false);if(restore)button.current?.focus();}
 useEffect(()=>{
   if(!open)return;
   const dismiss=(e:PointerEvent)=>{if(!box.current?.contains(e.target as Node))close();};
   document.addEventListener("pointerdown",dismiss);
   return ()=>document.removeEventListener("pointerdown",dismiss);
 },[open]);
 useEffect(()=>()=>window.clearTimeout(hover.current),[]);
 if(!actions.length&&!notice)return null;
 return <div ref={box} className="ears-more" onPointerEnter={e=>{
   if(e.pointerType==="mouse"&&actions.length&&!pinned.current){window.clearTimeout(hover.current);hover.current=window.setTimeout(()=>setOpen(true),350);}
 }} onPointerLeave={e=>{
   if(e.pointerType==="mouse"&&!pinned.current){window.clearTimeout(hover.current);hover.current=window.setTimeout(()=>setOpen(false),130);}
 }} onKeyDown={e=>{
   const keys=["ArrowDown","ArrowUp","Home","End","Escape"];
   if(!keys.includes(e.key))return;
   if(e.key==="Escape"&&open){e.preventDefault();e.stopPropagation();close(true);return}
   if(e.key==="Escape")return;
   e.preventDefault();pinned.current=true;setOpen(true);
   requestAnimationFrame(()=>{
    const items=Array.from(box.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')??[]);
    if(!items.length)return;
    const idx=items.indexOf(document.activeElement as HTMLButtonElement);
    const next=e.key==="Home"?0:e.key==="End"?items.length-1:e.key==="ArrowDown"?(idx+1)%items.length:idx<0?items.length-1:(idx+items.length-1)%items.length;
    items[next]?.focus();
   });
 }} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node)&&pinned.current)close();}}>
 {actions.length>0&&<button ref={button} type="button" className="ears-more-button" aria-label={name} title={name} aria-haspopup="menu" aria-expanded={open} onClick={()=>{
   window.clearTimeout(hover.current);
   if(open&&pinned.current)close();
   else {pinned.current=true;setOpen(true);}
 }}>
  <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor"><circle cx="4" cy="10" r="1.45"/><circle cx="10" cy="10" r="1.45"/><circle cx="16" cy="10" r="1.45"/></svg>
 </button>}
 {open&&actions.length>0&&<div className="ears-more-menu" role="menu" aria-label={name}>
   {actions.map(a=><button key={a.id} role="menuitem" type="button" disabled={a.disabled} onClick={()=>{close(true);void a.run();}}>{a.label}</button>)}
 </div>}
 {notice&&<span className="ears-action-notice" role="status">{notice}</span>}
 </div>;
}
