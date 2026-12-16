import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const root=mkdtempSync(join(tmpdir(),'action-replay-'));
process.env.TRIBUTARY_DATA_DIR=root;
const {db}=await import('../server/dist/lib/db.js');
const {initFollow,scan,evidence}=await import('../server/dist/lib/follow-source.js');
const {loadAssistant}=await import('../server/dist/lib/meeting-assistant.js');
try {
 const settings={LISTEN_ASSISTANT_USER_ID:'user',LISTEN_ASSISTANT_MODEL:'stub',LISTEN_ASSISTANT_URL:'http://127.0.0.1:8080/'};
 const disabled=loadAssistant(settings);
 assert.equal(disabled.followFrom,0);
 await assert.rejects(scan(disabled,'m'),/configured/);
 assert.throws(()=>loadAssistant({...settings,LISTEN_ASSISTANT_FOLLOW_FROM:'invalid'}));
 db.pragma('foreign_keys=OFF');
 db.exec(`CREATE TABLE local_meetings(id TEXT PRIMARY KEY,user_id TEXT,started INTEGER,stopped INTEGER,stage TEXT);
 CREATE TABLE local_meeting_segments(track_id TEXT,first INTEGER,at INTEGER,text TEXT);
 INSERT INTO local_meetings VALUES('m','user',10,NULL,'waiting'),('old','user',1,5,'ready'),('other','guest',12,NULL,'waiting');
 INSERT INTO tracks(id,recording_id,session_id,participant_id,type,mime_type,created_at,start_offset_ms) VALUES('t','m','s','p','mic','pcm',1,0);`);
 initFollow();initFollow();
 const add=db.prepare("INSERT INTO local_meeting_segments VALUES('t',0,?,?)");
 const a={n:1,title:'准备样本清单',detail:'交付清单',quote:'你给我们准备一份样本清单'};
 const b={...a,title:'整理分析结果',quote:'我这边先写分析结果'};
 add.run(1100,'比如说有几种思路。那就两个行动项。'+a.quote+'；另外就是'+b.quote+'。');
 let attempts=0;
 const agent={...disabled,followFrom:10,complete:async(input,role)=>{
   assert.equal(role,'follow');
   const prompt=JSON.parse(input);
   attempts++;
   if(prompt.focus){
     assert.deepEqual(prompt.focus,[1]);
     if(attempts===2)throw Error('offline');
     return JSON.stringify({items:[a,b,b]});
   }
   return JSON.stringify({items:[a]});
 }};
 await assert.rejects(scan(agent,'other'),/scope/);
 await assert.rejects(scan(agent,'old'),/scope/);
 await assert.rejects(scan(agent,'m'),/offline/);
 assert.equal(db.prepare('SELECT count(*) FROM local_follow_scan').pluck().get(),0);
 assert.equal(await scan(agent,'m'),2);
 assert.equal(await scan(agent,'m'),0);
 assert.equal(attempts,4);
 for(const text of ['不用了，'+a.quote,'如果'+a.quote,'例如假设'+a.quote,a.quote+'吗？','无关内容']){
    assert.equal(evidence(JSON.stringify({items:[a]}),[{n:1,text,at:0}]).length,0);
 }
 const vague={...a,n:2,quote:'我把这个东西发到群里',title:'同步相关材料'};
 add.run(2400,vague.quote);
 assert.equal(await scan({...agent,complete:async()=>JSON.stringify({items:[vague]})},'m'),1);
 assert.deepEqual(db.prepare('SELECT state FROM local_follow ORDER BY rowid').pluck().all(),['open','open','unclear']);
 assert.equal(db.prepare('SELECT through_ms FROM local_follow_audit').pluck().get(),2400);
 console.log('PASS opt-in, owner and time scope, mixed speech, multi-action retry, duplicate suppression, safe local review');
} finally {db.close();rmSync(root,{recursive:true,force:true})}
