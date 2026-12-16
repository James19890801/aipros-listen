import {useEffect,useLayoutEffect,useRef,useState,type ButtonHTMLAttributes} from "react";
import {createPortal} from "react-dom";

const icons={
  calendar:<><rect x="3.5" y="5" width="17" height="16" rx="3"/><path d="M7.5 3v4m9-4v4M4 10h16"/></>,
  duration:<><circle cx="12" cy="12" r="9"/><path d="M12 6.8v5.5l3.6 2"/></>,
  notes:<><rect x="4.5" y="3" width="15" height="18" rx="3"/><path d="M8.5 8h7m-7 4h7m-7 4h4"/></>,
  risk:<><path d="M10.3 4.6a2 2 0 0 1 3.4 0l8 13.1a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3zM12 9v4m0 3.5h.01"/></>,
  decision:<><circle cx="12" cy="12" r="9"/><path d="m8 12 2.6 2.6L16 9.2"/></>,
  tasks:<path d="M10 6h10m-10 6h10m-10 6h10M3 5.6l1.4 1.5L7 4m-4 8 1.4 1.4L7 10m-4 8 1.4 1.4L7 16"/>,
  forward:<path d="M5 12h14m-6-6 6 6-6 6"/>,

  day:<><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></>,
  night:<path d="M20.5 14.5A9 9 0 019.5 3.4a9 9 0 1011 11.1Z"/>,
  system:<><rect x="2.5" y="4" width="19" height="13.5" rx="2"/><path d="M12 18v3m-4 0h8"/></>,
  bookmark:<path d="M6 4.5A1.5 1.5 0 017.5 3h9A1.5 1.5 0 0118 4.5V21l-6-4-6 4z"/>,
  follow:<><circle cx="12" cy="12" r="7.5"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/></>,
  panel:<><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/></>,
  search:<><circle cx="10.5" cy="10.5" r="6.75"/><path d="m16 16 4.5 4.5"/></>,
  expand:<path d="M4 10V5q0-1 1-1h5m4 0h5q1 0 1 1v5m0 4v5q0 1-1 1h-5m-4 0H5q-1 0-1-1v-5"/>,
  collapse:<path d="M4 9h5V4m6 0v5h5m0 6h-5v5m-6 0v-5H4"/>,
  settings:<><path d="M3 7h3m5 0h10M3 17h10m5 0h3"/><circle cx="8.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/></>,
  copy:<><rect x="8" y="8" width="12" height="13" rx="2.5"/><path d="M15.5 5V4.8A1.8 1.8 0 0 0 13.7 3H5.5A2.5 2.5 0 0 0 3 5.5v8A2.5 2.5 0 0 0 5.5 16"/></>,
  download:<path d="M12 3v12m-4.5-4.5L12 15l4.5-4.5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>,
  chat:<><path d="M12 4H8a5 5 0 0 0-5 5v5a5 5 0 0 0 5 5h1l3 3 3-3h1a5 5 0 0 0 5-5v-2"/><path d="M18 2c.8 3.2 1.2 3.6 4 4.5-2.8.7-3.2 1.2-4 4.5-.8-3.3-1.3-3.8-4-4.5C16.7 5.6 17.2 5.2 18 2Z"/><path d="M8 13h6"/></>,
  audio:<><path d="M3 15v-3a9 9 0 0 1 18 0v3"/><rect x="3" y="12" width="4.5" height="8" rx="2"/><rect x="16.5" y="12" width="4.5" height="8" rx="2"/></>,
  mic:<><rect x="8.5" y="2" width="7" height="12" rx="3.5"/><path d="M5 10.5a7 7 0 0 0 14 0M12 18v4"/></>,
  edit:<path d="m15.5 5 3.5 3.5M4 20l4.5-1 12-12a2.5 2.5 0 0 0-3.5-3.5L5 15.5 4 20Z"/>,
  close:<path d="m6 6 12 12M18 6 6 18"/>,
  back:<path d="m10 6-6 6 6 6M4 12h16"/>,
  send:<path d="M12 20V4m-6 6 6-6 6 6"/>,
  next:<path d="m9 5 7 7-7 7"/>,
  prev:<path d="m15 5-7 7 7 7"/>
};
type Icon=keyof typeof icons;
export function Glyph({icon}:{icon:Icon}){
 return <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{icons[icon]}</svg>;
}
export function Action({icon,label,className="",...props}:{icon:Icon;label:string}&ButtonHTMLAttributes<HTMLButtonElement>){
 return <button type="button" className={"lt-action "+className} aria-label={label} data-hint={label} {...props}><Glyph icon={icon}/></button>;
}

// A portal keeps labels clear of scrolling panes, drawer edges and layout containment.
export function Hints(){
 const nodeRef=useRef<HTMLDivElement>(null);
 const [hint,set]=useState<{label:string;x:number;y:number;above:boolean}|null>(null);
 useLayoutEffect(()=>{
   const el=nodeRef.current;
   if(!hint||!el)return;
   if(typeof el.showPopover==="function"&&!el.matches(":popover-open")){
     el.setAttribute("popover","manual");el.showPopover();
   }
   const half=el.getBoundingClientRect().width/2+9;
   el.style.left=Math.max(half,Math.min(window.innerWidth-half,hint.x))+"px";
 },[hint]);
 useEffect(()=>{
   let timer:number|undefined;
   function hide(){window.clearTimeout(timer);set(null);}
   function show(e:Event){
     const node=e.target instanceof Element?e.target.closest<HTMLElement>("[data-hint]"):null;
     if(!node||node.matches(":disabled,[aria-haspopup][aria-expanded=true],details[open] summary"))return;
     if(e instanceof PointerEvent&&(e.pointerType==="touch"||e.relatedTarget instanceof Node&&node.contains(e.relatedTarget)))return;
     hide();
     timer=window.setTimeout(()=>{
       if(!node.isConnected||!node.dataset.hint||node.closest("details[open] summary"))return;
       const r=node.getBoundingClientRect(),above=r.bottom>window.innerHeight-54;
       const padding=Math.min(130,node.dataset.hint.length*7+20);
       set({label:node.dataset.hint,x:Math.max(padding,Math.min(window.innerWidth-padding,r.left+r.width/2)),y:above?r.top-8:r.bottom+8,above});
     },e.type==="focusin"?120:340);
   }
   function out(e:PointerEvent){
     const node=e.target instanceof Element?e.target.closest("[data-hint]"):null;
     if(node&&!(e.relatedTarget instanceof Node&&node.contains(e.relatedTarget)))hide();
   }
   document.addEventListener("pointerover",show);document.addEventListener("pointerout",out);
   document.addEventListener("focusin",show);document.addEventListener("focusout",hide);
   const cancel=["pointerdown","scroll","keydown","click"] as const;
   for(const name of cancel)document.addEventListener(name,hide,true);
   window.addEventListener("blur",hide);
   return ()=>{
     window.clearTimeout(timer);document.removeEventListener("pointerover",show);document.removeEventListener("pointerout",out);
     document.removeEventListener("focusin",show);document.removeEventListener("focusout",hide);
     for(const name of cancel)document.removeEventListener(name,hide,true);
     window.removeEventListener("blur",hide);
   };
 },[]);
 return hint?createPortal(<div ref={nodeRef} role="tooltip" className="lt-hint" style={{left:hint.x,top:hint.y,transform:hint.above?"translate(-50%,-100%)":"translateX(-50%)"}}>{hint.label}</div>,document.body):null;
}
