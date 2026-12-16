import type {FastifyInstance} from "fastify";
import {db} from "./db.js";
import {requireUser} from "./auth.js";
import {initFollow,scan,type Agent} from "./follow-source.js";

export function registerFollow(app:FastifyInstance,agent:Agent){
 initFollow();
 const retry=new Map<string,number>();
 let processing="";
 async function tick(){
   if(!agent.followFrom||processing)return;
   const candidates=db.prepare(`SELECT m.id FROM local_meetings m LEFT JOIN local_follow_scan p ON p.meeting=m.id
     WHERE m.user_id=? AND m.started>=? AND EXISTS (
       SELECT 1 FROM tracks t JOIN local_meeting_segments s ON s.track_id=t.id
       WHERE t.recording_id=m.id AND s.rowid>coalesce(p.cursor,0) AND length(trim(s.text))>0)
     ORDER BY (m.stopped IS NULL) DESC,m.started`).all(agent.localUserId,agent.followFrom) as {id:string}[];
   const next=candidates.find(m=>(retry.get(m.id)??0)<=Date.now());
   if(!next)return;
   processing=next.id;
   try{await scan(agent,next.id);retry.delete(next.id)}
   catch{retry.set(next.id,Date.now()+30000)}
   finally{processing=""}
 }
 const timer=setInterval(()=>void tick().catch(()=>app.log.warn("Follow-up scheduler unavailable")),6000);
 timer.unref();
 app.addHook("onClose",async()=>{clearInterval(timer)});
 app.get("/api/local/meetings/:id/follow",async(req,reply)=>{
   const u=requireUser(req,reply);if(!u)return;
   const {id}=req.params as {id:string};
   const m=db.prepare("SELECT started FROM local_meetings WHERE id=? AND user_id=?").get(id,u.id) as {started:number}|undefined;
   if(!m||u.id!==agent.localUserId)return reply.code(404).send({});
   const audit=db.prepare("SELECT through_ms FROM local_follow_audit WHERE meeting=?").get(id);
   const items=db.prepare("SELECT id,title,detail,quote,at,state FROM local_follow WHERE meeting=? ORDER BY at,created").all(id);
   return {enabled:!!agent.followFrom,earlier:m.started<agent.followFrom,pending:processing===id,retrying:retry.has(id),items,audit};
 });
}
