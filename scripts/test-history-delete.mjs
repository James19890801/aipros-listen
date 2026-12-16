// Run after building server. All data is synthetic.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {randomUUID} from "node:crypto";

const root=fs.mkdtempSync(path.join(os.tmpdir(),"lingting-delete-"));
process.env.TRIBUTARY_DATA_DIR=root;
delete process.env.LISTEN_ASSISTANT_USER_ID;
const dist="../server/"+(process.argv[2]||"dist");
await import(dist+"/routes/local-meetings.js");
const {db}=await import(dist+"/lib/db.js");
const {deleteMeeting,retryMeetingCleanup,pendingRemoval}=await import(dist+"/lib/delete-meeting.js");
const {initFollow}=await import(dist+"/lib/follow-source.js");
initFollow();
const run=(sql,...params)=>db.prepare(sql).run(...params);
function prepare(){
 const id=randomUUID(),track=randomUUID();
 run("INSERT INTO sessions(id,studio_id,title,invite_token,created_at) VALUES(?,'studio','meeting',?,1)",id,id);
 run("INSERT INTO participants(id,session_id,user_id,name,token,created_at) VALUES(?,?,'owner','test',?,1)",id,id,id);
 run("INSERT INTO recordings(id,session_id,started_at_ms) VALUES(?,?,1)",id,id);
 run("INSERT INTO local_meetings(id,user_id,session_id,participant_id,title,started,stopped,template,stage) VALUES(?,'owner',?,?,'fixture',1,2,'test','ready')",id,id,id);
 run("INSERT INTO tracks(id,recording_id,session_id,participant_id,type,mime_type,status,created_at) VALUES(?,?,?,?,'pcm','audio/pcm','ready',1)",track,id,id,id);
 run("INSERT INTO local_meeting_segments(track_id,first,last,at,text,model) VALUES(?,0,0,0,'test','test')",track);
 run("INSERT INTO local_meeting_retry VALUES(?,1,0,'retry')",track);
 run("INSERT INTO local_audio_archives VALUES(?,'ready',null,2)",id);
 run("INSERT INTO local_asr_rebuilds(id,meeting_id,status,started_at,updated_at) VALUES(?,?,'ready',1,2)",id,id);
 run("INSERT INTO local_asr_previous_versions VALUES(?,'old','old',1)",id);
 run("INSERT INTO local_managed_summary_turns(meeting_id,generation,request_key,session_id,created_at) VALUES(?,0,'a',?,1)",id,id);
 run("INSERT INTO local_follow(id,meeting,at,quote,title,detail,state,created) VALUES(?,?,1,'quote','title','detail','review',1)",id,id);
 run("INSERT INTO exports(id,session_id,recording_id,type,status,format,created_at) VALUES(?,?,?,'mixed_audio','ready','wav',1)",id,id,id);
 const paths=Array.of(path.join(root,'chunks',track,'0.bin'),path.join(root,'media',track+'.raw.wav'),path.join(root,'exports',id+'.wav'),path.join(root,'recording-archives',id,'recording.wav'),path.join(root,'recording-archives',id+'.staging','part'));
 for(const p of paths){fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,"audio");}
 return {id,paths};
}
try{
 run("INSERT INTO users VALUES('owner','test','demo','hash',1)");
 run("INSERT INTO studios VALUES('studio','owner','test',1)");
 const a=prepare(),b=prepare();
 const del=()=>deleteMeeting(a.id,'owner',1,false);
 assert.equal(deleteMeeting(a.id,'other',1,false),'missing');
 assert.equal(deleteMeeting(a.id,'owner',2,false),'busy');
 run("UPDATE local_meetings SET stopped=NULL WHERE id=?",a.id);
 assert.equal(del(),'busy');
 run("UPDATE local_meetings SET stopped=2 WHERE id=?",a.id);
 run("INSERT INTO recordings(id,session_id,started_at_ms) VALUES('extra',?,1)",a.id);
 assert.equal(del(),'shared');
 run("DELETE FROM recordings WHERE id='extra'");
 db.exec("CREATE TRIGGER break_delete BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT,'rollback'); END");
 assert.throws(del,/rollback/);
 assert(!pendingRemoval(a.id));
 assert(a.paths.every(p=>fs.existsSync(p)));
 assert.equal(db.prepare("SELECT count(*) FROM local_meeting_segments").pluck().get(),2);
 db.exec("DROP TRIGGER break_delete");
 const rm=fs.rmSync;
 try{
   fs.rmSync=()=>{throw Error('simulated disk failure')};
   assert.equal(del().cleanupPending,true);
 }finally{fs.rmSync=rm}
 assert(pendingRemoval(a.id));
 retryMeetingCleanup();
 assert(!pendingRemoval(a.id));
 assert.equal(del(),'missing');
 assert(a.paths.every(p=>!fs.existsSync(p)));
 assert(b.paths.every(p=>fs.existsSync(p)));
 for(const table of ['local_follow','local_meetings','local_asr_previous_versions','local_meeting_segments','local_audio_archives','local_meeting_retry','sessions','participants','recordings','tracks','exports']){
   assert.equal(db.prepare('SELECT count(*) FROM '+table).pluck().get(),1,table);
 }
 assert.equal(deleteMeeting(b.id,'owner',1,false).cleanupPending,false);
 assert(b.paths.every(p=>!fs.existsSync(p)));
 assert.deepEqual(db.pragma("foreign_key_check"),[]);
 console.log("PASS ownership, active and shared guards, rollback, retries, audio files, cascades and isolated deletion");
}finally{
 db.close();
 fs.rmSync(root,{recursive:true,force:true});
}
