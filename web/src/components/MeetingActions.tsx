import {useEffect,useRef,useState} from "react";

import {Glyph} from "./ListeningControls";
import {tr} from "../lib/listening-locale";

export type MeetingAction={id:string;label:string;run:()=>void|Promise<void>;disabled?:boolean};

export function MeetingActions({actions,name,notice}:{actions:MeetingAction[];name:string;notice?:string}){
 const [open,setOpen]=useState(false), box=useRef<HTMLDivElement>(null), button=useRef<HTMLButtonElement>(null);


 const [sharing,setSharing]=useState(false);
 const exports=actions.filter(a=>["export","all","previous","manifest","md"].includes(a.id));
 function group(next:boolean){
   setSharing(next);button.current?.focus();
   requestAnimationFrame(()=>box.current?.querySelector<HTMLButtonElement>('button[role=menuitem]')?.focus());
 }
 const items=exports.length<2?actions:sharing?
    [{id:"back",label:tr("返回操作"),run:()=>group(false)},...exports]:
    [...actions.filter(a=>!exports.includes(a)),{id:"share",label:tr("导出与复制"),run:()=>group(true)}];
 function close(restore=false){setSharing(false);setOpen(false);if(restore)button.current?.focus();}
 useEffect(()=>{
   if(!open)return;
   const dismiss=(e:PointerEvent)=>{if(!box.current?.contains(e.target as Node))close();};
   document.addEventListener("pointerdown",dismiss);
   return ()=>document.removeEventListener("pointerdown",dismiss);
 },[open]);

 if(!actions.length&&!notice)return null;
 return <div ref={box} className="ears-more" onKeyDown={e=>{




   const keys=["ArrowDown","ArrowUp","Home","End","Escape"];
   if(!keys.includes(e.key))return;
   if(e.key==="Escape"&&open){e.preventDefault();e.stopPropagation();if(sharing)group(false);else close(true);return}
   if(e.key==="Escape")return;
   e.preventDefault();setOpen(true);
   requestAnimationFrame(()=>{
    const items=Array.from(box.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')??[]);
    if(!items.length)return;
    const idx=items.indexOf(document.activeElement as HTMLButtonElement);
    const next=e.key==="Home"?0:e.key==="End"?items.length-1:e.key==="ArrowDown"?(idx+1)%items.length:idx<0?items.length-1:(idx+items.length-1)%items.length;
    items[next]?.focus();
   });
 }} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))close();}}>
 {actions.length>0&&<button ref={button} type="button" className="ears-more-button lt-action" aria-label={name} data-hint={name} aria-haspopup="menu" aria-expanded={open} onClick={()=>{

   if(open)close();
   else {setOpen(true);}
 }}>
  <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor"><circle cx="4" cy="10" r="1.45"/><circle cx="10" cy="10" r="1.45"/><circle cx="16" cy="10" r="1.45"/></svg>
 </button>}
 {open&&actions.length>0&&<div className="ears-more-menu" role="menu" aria-label={name}>
   {items.map(a=><button key={a.id} role="menuitem" type="button" disabled={a.disabled} onClick={()=>{if(!["back","share"].includes(a.id))close(true);void a.run();}}>{a.id==="back"&&<Glyph icon="prev"/>}{a.label}{a.id==="share"&&<Glyph icon="next"/>}</button>)}
 </div>}
 {notice&&<span className="ears-action-notice" role="status">{notice}</span>}
 </div>;
}
