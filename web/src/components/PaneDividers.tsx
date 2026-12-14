import {useLayoutEffect,useRef,useState,type PointerEvent} from "react";
import {tr} from "../lib/listening-locale";

type Side="left"|"right";
type Sizes=Partial<Record<Side,number>>;
const clamp=(x:number,min:number,max:number)=>Math.max(min,Math.min(max,Math.round(x)));
const pref="lingting.pane-widths.v1";
function read():Sizes {
 const result:Sizes={};
 try{
  const value=JSON.parse(localStorage.getItem(pref)??"{}");
  for(const key of ["left","right"] as const)if(Number.isFinite(value[key]))result[key]=value[key];
 }catch{}
 return result;
}
function save(next:Sizes){try{localStorage.setItem(pref,JSON.stringify(next))}catch{}}

export function paneSizes(width:number,left:boolean,right:boolean,sizes:Sizes){
 const edge=Math.max(10,Math.min(18,width*.01));
 const room=Math.floor(width-edge*((left?1:2)+(right?1:0))-420);
 const l=left?clamp(sizes.left??clamp(width*.21,258,326),252,Math.min(460,room-(right?302:0))):0;
 const r=right?clamp(sizes.right??(width>=1500?376:clamp(width*.34,302,344)),302,Math.min(680,room-l)):0;
 return {left:l,right:r,leftMax:Math.max(252,Math.min(460,room-r)),rightMax:Math.max(302,Math.min(680,room-l))};
}

export function PaneDividers({history,assistant}:{history:boolean;assistant:boolean}){
 const [width,measure]=useState(()=>window.innerWidth);
 const [sizes,set]=useState(read);
 const host=useRef<HTMLDivElement>(null);
 const drag=useRef<{id:number;side:Side;start:number;size:number;before:Sizes;last:Sizes}|null>(null);
 const left=history&&width>=761,right=assistant&&width>=800;
 const layout=paneSizes(width,left,right,sizes);
 useLayoutEffect(()=>{
   const frame=host.current!.parentElement!;
   const resize=()=>measure(frame.clientWidth);
   const observer=new ResizeObserver(resize);observer.observe(frame);resize();
   return ()=>observer.disconnect();
 },[]);
 useLayoutEffect(()=>{
   const root=host.current!.closest<HTMLElement>(".ears-fixed")!;
   if(left)root.style.setProperty("--side",layout.left+"px");else root.style.removeProperty("--side");
   if(right)root.style.setProperty("--assistant-width",layout.right+"px");else root.style.removeProperty("--assistant-width");
   return ()=>{root.style.removeProperty("--side");root.style.removeProperty("--assistant-width")};
 },[layout.left,layout.right,left,right]);
 useLayoutEffect(()=>{
   const cleanup=()=>{drag.current=null;document.documentElement.classList.remove("lt-dragging")};
   const blur=()=>{if(drag.current){set(drag.current.before);cleanup()}};
   window.addEventListener("blur",blur);
   return ()=>{window.removeEventListener("blur",blur);cleanup()};
 },[left,right]);
 function divider(side:Side){
   const min=side==="left"?252:302,max=side==="left"?layout.leftMax:layout.rightMax;
   const sign=side==="left"?1:-1;
   const label=tr(side==="left"?"调整历史栏宽度":"调整会议助手宽度");
   function update(value?:number){
     const next={...sizes};
     if(value===undefined)delete next[side];else next[side]=clamp(value,min,max);
     set(next);save(next);
   }
   function move(e:PointerEvent){
     const d=drag.current;
     if(!d||d.id!==e.pointerId||d.side!==side)return;
     const value=clamp(d.size+sign*(e.clientX-d.start),min,max);
     d.last={...d.before,[side]:value};set(d.last);
   }
   function finish(cancel:boolean){
     const d=drag.current;
     if(!d||d.side!==side)return;
     if(cancel)set(d.before);else save(d.last);
     drag.current=null;document.documentElement.classList.remove("lt-dragging");
   }
   return <div key={side} className={"lt-split lt-split-"+side} role="separator" tabIndex={0}
    aria-orientation="vertical" aria-label={label} aria-valuenow={layout[side]} aria-valuemin={min} aria-valuemax={max}
    title={label+" · "+tr("双击恢复默认宽度")} onDoubleClick={()=>update()}
    onPointerDown={e=>{
      if(!e.isPrimary||e.button!==0||drag.current)return;
      e.preventDefault();e.currentTarget.focus({preventScroll:true});e.currentTarget.setPointerCapture(e.pointerId);
      drag.current={id:e.pointerId,side,start:e.clientX,size:layout[side],before:sizes,last:sizes};
      document.documentElement.classList.add("lt-dragging");
    }} onPointerMove={move} onPointerUp={e=>{if(drag.current?.id===e.pointerId){move(e);finish(false)}}}
    onLostPointerCapture={()=>finish(true)} onPointerCancel={()=>finish(true)}
    onKeyDown={e=>{
      if(e.key==="Escape"&&drag.current){e.preventDefault();e.stopPropagation();finish(true);return}
      if(drag.current||!["ArrowLeft","ArrowRight","Home","End","Enter"].includes(e.key))return;
      e.preventDefault();e.stopPropagation();
      if(e.key==="Enter")update();
      else update(e.key==="Home"?min:e.key==="End"?max:layout[side]+sign*(e.key==="ArrowRight"?1:-1)*(e.shiftKey?32:8));
    }}/>;
 }
 return <div className="lt-dividers" ref={host}>
   {left&&divider("left")}{right&&divider("right")}
 </div>;
}
