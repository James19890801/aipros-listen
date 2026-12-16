import {useEffect,useState} from "react";
import {api} from "../lib/api";
import {tr} from "../lib/listening-locale";

type Item={id:string;title:string;detail:string;quote:string;at:number;state:string};
type List={enabled:boolean;earlier:boolean;pending:boolean;retrying:boolean;items:Item[];audit?:{through_ms:number}};
function stamp(ms:number){
 const seconds=Math.floor(ms/1000);
 return Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0");
}
export function MeetingFollow({base,jump,live}:{base:string;jump:(at:number)=>void;live:boolean}){
 const [list,setList]=useState<List>(),[offline,setOffline]=useState(false);
 useEffect(()=>{
   let done=false,timer=0;
   async function read(){
     try{
       const data=await api<List>(base+"/follow",{timeout:8000});
       if(!done){setList(data);setOffline(false)}
     }catch{if(!done)setOffline(true)}
     finally{if(!done)timer=window.setTimeout(read,live?4000:12000)}
   }
   void read();return ()=>{done=true;clearTimeout(timer)};
 },[base,live]);
 const status=offline?tr("读取失败，稍后重试"):!list?tr("正在检查行动项"):!list.enabled?tr("行动提取未开启"):list.earlier?tr("本场早于启用时间"):list.retrying?tr("提取失败，稍后自动重试"):list.pending?tr("正在检查行动项"):!list.items.length?tr("尚未发现明确行动"):tr("仅本机保存");
 return <section className="lt-follow-list" aria-label={tr("跟进")}>
   <p role="status">{status} {list?.audit&&<span>{tr("已核对至")} {stamp(list.audit.through_ms)}</span>}</p>
   {list?.items.map(i=><details key={i.id}>
     <summary>{i.title} {i.state==="unclear"&&<small>{tr("待核实")}</small>}</summary>
     <p>{i.detail}</p>
     <button type="button" className="lt-source" onClick={()=>jump(i.at)}>{stamp(i.at)} · {i.quote}</button>
   </details>)}
 </section>;
}
