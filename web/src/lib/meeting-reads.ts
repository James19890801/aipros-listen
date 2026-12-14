import {api,ApiError} from "./api";

// A single in-flight GET per subscription. Writes are never retried here.
export function readMeeting<T>(path:string,receive:(data:T)=>number|void,onError:(retry:boolean)=>void){
 let stopped=false,timer=0,failures=0;
 async function load(){
   let value:T;
   try{value=await api<T>(path,{timeout:7500})}
   catch(e){
     if(stopped)return;
     const transient=!(e instanceof ApiError)||e.status>=500||[408,429].includes(e.status);
     onError(transient);
     if(transient)timer=window.setTimeout(load,Math.min(15000,1000*2**Math.min(failures++,4)));
     return;
   }
   if(stopped)return;
   failures=0;
   const delay=receive(value);
   if(delay)timer=window.setTimeout(load,delay);
 }
 timer=window.setTimeout(load,0);
 return ()=>{stopped=true;window.clearTimeout(timer)};
}
