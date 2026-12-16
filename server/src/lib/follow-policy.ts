import {z} from "zod";

const id=z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
// Mentions are always sourced from the authenticated installation, never ASR.
export function ownerMention(owner:string){
 return [{target_type:"HUMAN",target_id:id.parse(owner)}];
}
export function notice(owner:string){
 return "@"+id.parse(owner)+" 请查看这条会议进展。";
}

export function verifiedOwnerMention(owner:string,mentions?:{target_id:string;target_type:string}[]|null){
 return mentions?.length===1&&mentions[0].target_type==="HUMAN"&&mentions[0].target_id===id.parse(owner);
}

export type Entry={key:number;title:string;kind:string;[field:string]:unknown};
export function batches(entries:Entry[]){
 const chunks:Entry[][]=[];let size=0;
 for(const entry of entries){
   const length=JSON.stringify(entry).length;
   if(!chunks.length||size+length>20000){chunks.push([]);size=0}
   chunks[chunks.length-1].push(entry);size+=length;
 }
 return chunks;
}
function brief(summary:string|undefined|null,description:string|undefined|null){
 return summary?.trim()?{summary:summary.slice(0,2000)}:{description:description?.slice(0,2000)??""};
}

// Only disclose details for candidates that survived the preceding stage.
// Global indices are stable across batches and may never cross batch boundaries.
export async function narrowCandidates(
 targets:{kind:string;title:string;summary?:string|null;description?:string|null}[],
 select:(stage:"titles"|"brief",batch:Entry[])=>Promise<number[]>
){
 async function filter(stage:"titles"|"brief",entries:Entry[]){
   const kept=new Set<number>();
   for(const batch of batches(entries)){
     const keys=await select(stage,batch);
     for(const key of keys){
       if(!batch.some(e=>e.key===key))throw Error("Unknown candidate");
       kept.add(key);
     }
   }
   return entries.filter(e=>kept.has(e.key));
 }
 const named=await filter("titles",targets.map(({title,kind},i)=>({key:i+1,title,kind})));
 return filter("brief",named.map(e=>{
   const t=targets[e.key-1];
   return {...e,...brief(t.summary,t.description)};
 }));
}
