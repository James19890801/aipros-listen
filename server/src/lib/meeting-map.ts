import {changedFacts} from "./meeting-context.js";
import type {FastifyInstance} from "fastify";
import {z} from "zod";
import {db} from "./db.js";
import {requireUser} from "./auth.js";
import type {loadAssistant} from "./meeting-assistant.js";

type Agent=NonNullable<ReturnType<typeof loadAssistant>>;
type Line={seq:number;at:number;text:string};
const title=z.string().trim().min(1).max(36);
const topic=z.object({name:title,at:z.number().int().nonnegative(),detail:z.string().trim().min(1).max(170),
  question:z.string().trim().max(100).default(""),parent:z.string().trim().max(36).default(""),relation:z.string().trim().max(12).default("")});
// Seven is a presentation target, not a reason to lose an entire update.
const schema=z.object({title,topics:z.array(z.unknown()).min(1).max(64)});
type Topic=z.infer<typeof topic>;
type Graph={title:string;topics:Topic[]};
type Snapshot={seq:number;updated:number;body:string};
const parse=(raw:string)=>JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/,""));
export function validateGraph(raw:string,allowed:Set<number>):Graph {
 const result=schema.parse(parse(raw));
 const unique=new Map<string,Topic>();
 for(const item of result.topics){
   const parsed=topic.safeParse(item);
   if(!parsed.success||!allowed.has(parsed.data.at))continue;
   const t=parsed.data;
   if((unique.get(t.name)?.at??-1)<=t.at)unique.set(t.name,t);
 }
 if(!unique.size)throw Error("No supported topics");
 // Preserve tree order while keeping recent evidence and up to two open questions.
 const newest=[...unique.values()].sort((a,b)=>b.at-a.at);
 const keep=new Set(newest.filter(t=>t.question).slice(0,2));
 for(const t of newest){
   if(keep.size===12)break;
   keep.add(t);
 }
 const topics=[...unique.values()].filter(t=>keep.has(t));
 const depths=new Map<string,number>();
 for(const t of topics){
   const parentDepth=depths.get(t.parent);
   if(parentDepth===undefined||parentDepth>=6){t.parent="";t.relation="";}
   depths.set(t.name,t.parent?parentDepth!+1:0);
 }
 return {title:result.title,topics};
}
async function infer(agent:Agent,role:"map"|"polish",prompt:string,valid=()=>true){
 if(!valid())throw Error("Task expired");
 return agent.complete(prompt,role);
}

export function registerMeetingMap(app:FastifyInstance,agent:Agent) {
 const owner=agent.localUserId;
 db.exec(`CREATE TABLE IF NOT EXISTS local_topic_maps(
 meeting_id TEXT PRIMARY KEY REFERENCES local_meetings(id) ON DELETE CASCADE,
 seq INTEGER NOT NULL,updated INTEGER NOT NULL,body TEXT NOT NULL)`);
 const snapshot=(id:string)=>db.prepare("SELECT seq,updated,body FROM local_topic_maps WHERE meeting_id=?").get(id) as Snapshot|undefined;
 const active=()=>db.prepare("SELECT id,started FROM local_meetings WHERE user_id=? AND stopped IS NULL ORDER BY started DESC LIMIT 1").get(owner) as {id:string;started:number}|undefined;
 const enabled=()=>{const row=db.prepare("SELECT prefs FROM local_insight_settings WHERE user_id=?").get(owner) as {prefs:string}|undefined;return !row||JSON.parse(row.prefs).enabled===true};
 const owned=(id:string,uid:string)=>uid===owner&&!!db.prepare("SELECT 1 FROM local_meetings WHERE id=? AND user_id=?").get(id,uid);
 const source=" FROM local_meeting_segments s JOIN tracks t ON t.id=s.track_id WHERE t.recording_id=? AND length(trim(s.text))>0 ";
 let pending="",failed="",scheduled="",next=0,failures=0,closed=false,polishing=false;
 const save=db.prepare("INSERT OR REPLACE INTO local_topic_maps(meeting_id,seq,updated,body) VALUES(?,?,?,?)");
 async function tick(){
   if(closed||!agent.agents.map||pending||!enabled())return;
   const m=active();if(!m)return;
   const prior=snapshot(m.id);
   if(scheduled!==m.id){
     scheduled=m.id;next=(prior?.updated??m.started)+90000;failures=0;failed="";
   }
   if(Date.now()<next)return;
   const lines=db.prepare("SELECT s.rowid seq,s.at,s.text"+source+" AND s.rowid>? ORDER BY s.rowid LIMIT 220").all(m.id,prior?.seq??0) as Line[];
   if(lines.reduce((n,l)=>n+l.text.length,0)<20)return;
   const fresh:Pick<Line,"at"|"text">[]=[];
   let length=0;
   for(const line of lines){
     if(length>=12000)break;
     fresh.push({at:line.at,text:line.text.slice(0,2000)});length+=line.text.length;
   }
   const prev:Graph|null=prior?JSON.parse(prior.body):null;
   const valid=()=>!closed&&enabled()&&owned(m.id,owner);
   const started=Date.now();
   pending=m.id;
   try{
     const raw=await infer(agent,"map",JSON.stringify({previous:prev,lines:fresh}),valid);
     if(!valid())return;
     const graph=validateGraph(raw,new Set([...fresh.map(l=>l.at),...prev?.topics.map(t=>t.at)??[]]));
     if(prev&&!graph.topics.some(t=>fresh.some(l=>l.at===t.at)))
       throw Error("No evidence from the new transcript");
     save.run(m.id,lines[fresh.length-1].seq,Date.now(),JSON.stringify(graph));
     failed="";failures=0;next=Math.max(started+90000,Date.now()+5000);
   }catch(error){
     failed=m.id;
     const delay=Math.min(60000,15000*2**Math.min(2,failures++));
     next=Date.now()+delay;
     app.log?.warn({reason:error instanceof Error?error.name:"unknown",retryMs:delay},"Meeting map update failed");
   }
   finally{pending="";}
 }
 const timer=setInterval(()=>void tick().catch(()=>{next=Date.now()+90000}),5000);
 timer.unref();app.addHook("onClose",async()=>{closed=true;clearInterval(timer)});
 app.get("/api/local/meetings/:id/map",async(req,reply)=>{
   const u=requireUser(req,reply);if(!u)return;
   const {id}=req.params as {id:string};
   if(!owned(id,u.id))return reply.code(404).send({});
   const row=snapshot(id);
   return {available:!!agent.agents.map,polish:!!agent.agents.polish,graph:row?JSON.parse(row.body):null,updated:row?.updated,pending:pending===id,failed:failed===id&&pending!==id};
 });
 app.post("/api/local/meetings/:id/polish",async(req,reply)=>{
   const u=requireUser(req,reply);if(!u)return;
   const {id}=req.params as {id:string};
   if(!owned(id,u.id)||!agent.agents.polish)return reply.code(404).send({});
   const input=z.object({key:z.string().min(1).max(120)}).strict().safeParse(req.body);
   if(!input.success)return reply.code(400).send({});
   if(polishing)return reply.code(409).send({});
   const rows=db.prepare("SELECT s.track_id||':'||s.first AS key,s.at,s.text"+source+" ORDER BY s.at,s.track_id,s.first").all(id) as {key:string;text:string;at:number}[];
   const index=rows.findIndex(l=>l.key===input.data.key);
   if(index<0||rows[index].text.length>2000)return reply.code(409).send({});
   const context=rows.slice(Math.max(0,index-3),index+4).map(l=>({target:l===rows[index],text:l.text.slice(0,2000)}));
   polishing=true;
   try{
     const raw=await infer(agent,"polish",JSON.stringify(context),()=>!closed);
     const suggestion=z.object({text:z.string().trim().min(1).max(2600)}).parse(parse(raw));
     return {source:rows[index].text,text:changedFacts(rows[index].text,suggestion.text)?rows[index].text:suggestion.text};
   }catch{return reply.code(502).send({})}
   finally{polishing=false}
 });
 return tick;
}
