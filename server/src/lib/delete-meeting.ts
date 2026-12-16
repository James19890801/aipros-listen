import fs from "node:fs";
import path from "node:path";
import { db } from "./db.js";
import { CHUNKS_DIR, DATA_DIR, EXPORTS_DIR, MEDIA_DIR } from "./storage.js";

// The DB commit and unlink cannot be atomic. Persist only opaque IDs until
// all managed files have gone, including intermediate chunks.
db.exec(`CREATE TABLE IF NOT EXISTS local_meeting_cleanup(
 id TEXT PRIMARY KEY, tracks TEXT NOT NULL, exports_json TEXT NOT NULL
)`);
type Cleanup={id:string;tracks:string;exports_json:string};
const archives=path.join(DATA_DIR,"recording-archives");
const safe=(id:string)=>/^[a-zA-Z0-9_-]+$/.test(id);
function directory(p:string){
 const s=fs.lstatSync(p,{throwIfNoEntry:false});
 if(s&&!s.isDirectory())throw Error("Unexpected storage path");
 return !!s;
}
function validate(job:Cleanup){
 const tracks:string[]=JSON.parse(job.tracks),exports:string[]=JSON.parse(job.exports_json);
 if(![job.id,...tracks,...exports].every(safe))throw Error("Invalid storage ID");
 for(const dir of [CHUNKS_DIR,MEDIA_DIR,EXPORTS_DIR,archives])directory(dir);
 return {tracks,exports};
}
function cleanup(job:Cleanup){
 try{
   const {tracks,exports}=validate(job);
   // Never unlink files if an ID was subsequently claimed by a new recording.
   if(db.prepare("SELECT 1 FROM recordings WHERE id=? COLLATE NOCASE").get(job.id)
      ||tracks.some(id=>db.prepare("SELECT 1 FROM tracks WHERE id=? COLLATE NOCASE").get(id))
      ||exports.some(id=>db.prepare("SELECT 1 FROM exports WHERE id=? COLLATE NOCASE").get(id)))return false;
   const remove=(dir:string,name:string)=>fs.rmSync(path.join(dir,name),{recursive:true,force:true});
   for(const track of tracks)remove(CHUNKS_DIR,track);
   for(const [dir,ids] of [[MEDIA_DIR,tracks],[EXPORTS_DIR,exports]] as const){
     for(const file of fs.readdirSync(dir))if(ids.includes(file.split(".")[0])&&file.includes("."))fs.unlinkSync(path.join(dir,file));
   }
   remove(archives,job.id);
   remove(archives,job.id+".staging");
   db.prepare("DELETE FROM local_meeting_cleanup WHERE id=?").run(job.id);
   return true;
 }catch{return false;}
}
export function retryMeetingCleanup(){
 for(const job of db.prepare("SELECT * FROM local_meeting_cleanup").all() as Cleanup[])cleanup(job);
}
export function pendingRemoval(id:string){
 return !!db.prepare("SELECT 1 FROM local_meeting_cleanup WHERE id=? COLLATE NOCASE").get(id);
}
type Meeting={session_id:string;participant_id:string;started:number;stopped:number|null;stage:string};
export function deleteMeeting(id:string,owner:string,started:number,busy:boolean){
 const job=db.transaction(()=>{
   const m=db.prepare("SELECT session_id,participant_id,started,stopped,stage FROM local_meetings WHERE id=? AND user_id=?").get(id,owner) as Meeting|undefined;
   if(!m)return "missing" as const;
   const has=(sql:string,...args:string[])=>!!db.prepare(sql).get(...args);
   if(m.started!==started||!m.stopped||busy||m.stage==="running"
      ||has("SELECT 1 FROM local_audio_archives WHERE meeting_id=? AND status='sealing'",id)
      ||has("SELECT 1 FROM local_asr_rebuilds WHERE meeting_id=? AND status='running'",id)
      ||has("SELECT 1 FROM tracks WHERE recording_id=? AND status NOT IN ('ready','failed')",id)
      ||has("SELECT 1 FROM exports WHERE recording_id=? AND status IN ('queued','processing')",id))return "busy" as const;
   // Only a dedicated personal session can be removed via history.
   if(!has("SELECT 1 FROM recordings WHERE id=? AND session_id=?",id,m.session_id)
      ||has("SELECT 1 FROM recordings WHERE session_id=? AND id<>?",m.session_id,id)
      ||has("SELECT 1 FROM participants WHERE session_id=? AND id<>?",m.session_id,m.participant_id)
      ||has("SELECT 1 FROM tracks WHERE (session_id=? OR participant_id=?) AND recording_id<>?",m.session_id,m.participant_id,id)
      ||has("SELECT 1 FROM exports WHERE session_id=? AND recording_id<>?",m.session_id,id)
      ||has("SELECT 1 FROM transcripts WHERE session_id=? AND recording_id<>?",m.session_id,id))return "shared" as const;
   const ids=(table:"tracks"|"exports")=>JSON.stringify(db.prepare("SELECT id FROM "+table+" WHERE recording_id=?").pluck().all(id));
   const row={id,tracks:ids("tracks"),exports_json:ids("exports")};
   validate(row);
   db.prepare("INSERT INTO local_meeting_cleanup VALUES (@id,@tracks,@exports_json)").run(row);
   for(const table of ["local_asr_previous_versions","local_asr_rebuild_segments"])
     db.prepare("DELETE FROM "+table+" WHERE job_id IN (SELECT id FROM local_asr_rebuilds WHERE meeting_id=?)").run(id);
   for(const table of ["local_meeting_final_pass","local_asr_rebuilds","local_audio_archives","local_managed_summary_turns"])
     db.prepare("DELETE FROM "+table+" WHERE meeting_id=?").run(id);
   for(const table of ["local_meeting_retry","local_meeting_segments"])
     db.prepare("DELETE FROM "+table+" WHERE track_id IN (SELECT id FROM tracks WHERE recording_id=?)").run(id);
   // FK cascades cover editions, Q&A, maps, follow-ups, recordings and chunks.
   db.prepare("DELETE FROM local_meetings WHERE id=? AND user_id=?").run(id,owner);
   db.prepare("DELETE FROM sessions WHERE id=?").run(m.session_id);
   return row;
 }).immediate();
 if(typeof job==="string")return job;
 return {deleted:true,cleanupPending:!cleanup(job),tracks:JSON.parse(job.tracks) as string[]};
}
