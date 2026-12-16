import type { FastifyReply } from "fastify";

// Decode UTF-8 across network boundaries. EOF never implies successful completion.
export async function* events(response:Response){
  if(!response.ok||!response.body||!response.headers.get("content-type")?.includes("text/event-stream"))
    throw Error("Expected an event stream");
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer="";
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)return;
      buffer+=value;
      let split;
      while((split=/\r?\n\r?\n/.exec(buffer))){
        const lines=buffer.slice(0,split.index).split(/\r?\n/);
        buffer=buffer.slice(split.index+split[0].length);
        const data=lines.filter(l=>l.startsWith("data:")).map(l=>l.slice(5).replace(/^ /,""));
        if(data.length)yield {event:lines.find(l=>l.startsWith("event:"))?.slice(6).trim()||"message",data:data.join("\n")};
      }
      if(buffer.length>1024*1024)throw Error("Oversize event");
    }
  }finally{await reader.cancel().catch(()=>{});}
}

// A second tab can resume the current answer without submitting another model request.
export class QuestionStream {
  private text="";
  private clients=new Set<FastifyReply["raw"]>();
  constructor(private question:string){}
  listen(reply:FastifyReply){
    if(this.clients.size>=6)return reply.code(429).send({error:"连接过多"});
    reply.hijack();
    const res=reply.raw;
    res.writeHead(200,{"Content-Type":"text/event-stream; charset=utf-8","Cache-Control":"no-store, no-transform","X-Accel-Buffering":"no"});
    res.write("event: start\ndata: "+JSON.stringify({question:this.question,text:this.text})+"\n\n");
    this.clients.add(res);
    const heartbeat=setInterval(()=>{if(!res.destroyed&&!res.writableNeedDrain)res.write(": ping\n\n");},12000);
    res.once("close",()=>{clearInterval(heartbeat);this.clients.delete(res);});
  }
  private send(event:string,body:unknown){
    const frame="event: "+event+"\ndata: "+JSON.stringify(body)+"\n\n";
    for(const client of this.clients){
      if(client.destroyed)continue;
      if(client.writableLength>1024*1024){client.destroy();continue;}
      client.write(frame);
    }
  }
  update=(text:string)=>{
    if(text===this.text)return;
    if(text.startsWith(this.text))this.send("delta",{text:text.slice(this.text.length)});
    else this.send("replace",{text});
    this.text=text;
  };
  finish(event:"done"|"failed",data:unknown){
    this.send(event,data);
    for(const client of this.clients)client.end();
    this.clients.clear();
  }
}
