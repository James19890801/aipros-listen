import {tr} from "./listening-locale";
export type History={turns:{question:string;answer:string}[];pending:boolean};
export type PartialAnswer={question:string;text:string};

// POST starts a turn. GET only joins an existing turn, including after a tab switch.
export async function readAnswer(url:string,question:string|undefined,show:(p:PartialAnswer)=>void,signal:AbortSignal):Promise<History>{
 const response=await fetch(url,{
   method:question?"POST":"GET",credentials:"include",cache:"no-store",signal,
   headers:{Accept:"text/event-stream",...(question?{"Content-Type":"application/json"}:{})},
   body:question?JSON.stringify({question}):undefined
 });
 if(!response.ok){
   const error=await response.json().catch(()=>null);
   throw Error(error?.error||tr("发送失败，请重试"));
 }
 if(!response.headers.get("content-type")?.includes("text/event-stream")){
   const history=await response.json();
   if(!Array.isArray(history?.turns))throw Error(tr("未能读取问答。"));
   return history;
 }
 if(!response.body)throw Error(tr("问答连接中断，请重试"));
 const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
 let buffer="",text="",prompt=question??"";
 try{
   while(true){
     const chunk=await reader.read();
     if(chunk.done)throw Error(tr("问答连接中断，请重试"));
     buffer+=chunk.value;
     let frame;
     while((frame=/\r?\n\r?\n/.exec(buffer))){
       const lines=buffer.slice(0,frame.index).split(/\r?\n/);
       buffer=buffer.slice(frame.index+frame[0].length);
       const event=lines.find(l=>l.startsWith("event:"))?.slice(6).trim();
       const values=lines.filter(l=>l.startsWith("data:")).map(l=>l.slice(5).trimStart());
       if(!values.length)continue;
       const data=JSON.parse(values.join("\n"));
       if(event==="failed")throw Error(data.error||tr("发送失败，请重试"));
       if(event==="done"&&Array.isArray(data.turns))return data;
       if(event==="start")prompt=data.question;
       if(event==="delta")text+=data.text;
       else if(event==="start"||event==="replace")text=data.text;
       else continue;
       show({question:prompt,text});
     }
   }
 }finally{await reader.cancel().catch(()=>{});}
}
