import fs from "node:fs";
import fsp,{type FileHandle} from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { db } from "./db.js";
import { DATA_DIR,chunkPath } from "./storage.js";

const root=path.join(DATA_DIR,"recording-archives");
const rate=16000, bytesPerMs=32, headerSize=44;
const mono="audio/pcm;rate=16000;channels=1;format=s16le";
type SourceTrack={id:string;start_offset_ms:number;size_bytes:number;final_chunk_count:number};
type SourceChunk={idx:number;size_bytes:number;sha256:string|null};
type Part={index:number;wavOffset:number;size:number;sha256:string};
type Take={trackId:string;meetingStartMs:number;durationMs:number;wavOffset:number;size:number;chunks:Part[]};
type Gap={fromMs:number;toMs:number};
export type ArchiveManifest={formatVersion:1;meetingId:string;sourceFingerprint:string;
 audioFile:"recording.wav";sampleRate:16000;channels:1;bitsPerSample:16;wavBytes:number;wavSha256:string;
 timeline:"concatenated-captured-audio-no-inserted-silence";interrupted:boolean;
 meetingStartedAt:number;meetingStoppedAt:number;gaps:Gap[];takes:Take[];sealedAt:number};
type Meeting={id:string;started:number;stopped:number;interrupted:number};
type Status={status:"sealing"|"ready"|"failed";error:string|null;updated_at:number};
class ArchiveDeferred extends Error {}
const sha=(data:Buffer|string)=>createHash("sha256").update(data).digest("hex");
const validId=(id:string)=>/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);
function folder(id:string){if(!validId(id))throw new Error("archive id invalid");return path.join(root,id);}
export function archiveFile(id:string,kind:"wav"|"manifest"){return path.join(folder(id),kind==="wav"?"recording.wav":"manifest.json");}
export function initLocalArchive(){
 db.exec("CREATE TABLE IF NOT EXISTS local_audio_archives(meeting_id TEXT PRIMARY KEY REFERENCES local_meetings(id),status TEXT NOT NULL,error TEXT,updated_at INTEGER NOT NULL)");
}
export function archiveStatus(id:string):Status|undefined{
 return db.prepare("SELECT status,error,updated_at FROM local_audio_archives WHERE meeting_id=?").get(id) as Status|undefined;
}
export function retryArchive(id:string){
 db.prepare("DELETE FROM local_audio_archives WHERE meeting_id=? AND status='failed'").run(id);
}
function mark(id:string,status:Status["status"],error:string|null=null){
 db.prepare("INSERT INTO local_audio_archives VALUES(?,?,?,?) ON CONFLICT(meeting_id) DO UPDATE SET status=excluded.status,error=excluded.error,updated_at=excluded.updated_at").run(id,status,error,Date.now());
}
function captureOpen(){return !!db.prepare("SELECT 1 FROM local_meetings WHERE stopped IS NULL LIMIT 1").get();}
function assertIdle(){if(captureOpen())throw new ArchiveDeferred();}
function source(m:Meeting){
 const tracks=(db.prepare("SELECT id,start_offset_ms,size_bytes,final_chunk_count FROM tracks WHERE recording_id=? AND mime_type=? AND status='ready' AND final_chunk_count IS NOT NULL ORDER BY start_offset_ms,created_at,id").all(m.id,mono) as SourceTrack[]).map(t=>({
  ...t,chunks:db.prepare("SELECT idx,size_bytes,sha256 FROM chunks WHERE track_id=? ORDER BY idx").all(t.id) as SourceChunk[]
 }));
 const total=tracks.reduce((v,t)=>v+t.size_bytes,0);
 if(!total||total>0xffffffff-36||!Number.isSafeInteger(total)||tracks.some(t=>t.chunks.length!==t.final_chunk_count||t.chunks.some((c,i)=>c.idx!==i||c.size_bytes<=0||c.size_bytes%2!==0)||t.chunks.reduce((v,c)=>v+c.size_bytes,0)!==t.size_bytes))
  throw new Error("音频分片清单不完整，无法封存；原始分片未改动。");
 const fingerprint=sha(JSON.stringify([m.id,m.started,m.stopped,m.interrupted,tracks]));
 return {tracks,total,fingerprint};
}
function wavHeader(size:number){
 const b=Buffer.alloc(headerSize);
 b.write("RIFF",0);b.writeUInt32LE(size+36,4);b.write("WAVEfmt ",8);b.writeUInt32LE(16,16);
 b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(rate,24);b.writeUInt32LE(32000,28);
 b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write("data",36);b.writeUInt32LE(size,40);
 return b;
}
async function syncDirectory(dir:string){
 const f=await fsp.open(dir,"r");try{await f.sync();}finally{await f.close();}
}
async function writeAll(f:FileHandle,b:Buffer,at:number){
 let n=0;
 while(n<b.length){
   const r=await f.write(b,n,b.length-n,at+n);
   if(r.bytesWritten<=0)throw new Error("无法写入完整录音档案。");
   n+=r.bytesWritten;
 }
}
export function archiveManifest(id:string):ArchiveManifest{
 const a=JSON.parse(fs.readFileSync(archiveFile(id,"manifest"),"utf8")) as ArchiveManifest;
 if(a.formatVersion!==1||a.meetingId!==id||a.audioFile!=="recording.wav"||a.sampleRate!==rate||a.channels!==1||a.bitsPerSample!==16||!Number.isSafeInteger(a.wavBytes)||a.wavBytes<=headerSize||!Array.isArray(a.takes)||!Array.isArray(a.gaps)||!(/^[a-f0-9]{64}$/.test(a.wavSha256)))
  throw new Error("录音档案清单校验失败。");
 return a;
}
async function validateCommitted(id:string,fingerprint:string,wavBytes:number){
 const a=archiveManifest(id);
 if(a.sourceFingerprint!==fingerprint||a.wavBytes!==wavBytes)throw new Error("录音档案与分片清单不一致；未覆盖已有档案。");
 const hash=createHash("sha256");
 let n=0;
 for await(const b of fs.createReadStream(archiveFile(id,"wav"))){assertIdle();hash.update(b);n+=b.length;}
 if(n!==a.wavBytes||hash.digest("hex")!==a.wavSha256)throw new Error("已存在的录音档案未通过校验；原始分片保留。");
 await syncDirectory(root);
}
async function seal(m:Meeting){
 const dst=folder(m.id);
 const tmp=dst+".staging";
 const {tracks,total,fingerprint}=source(m);
 await fsp.mkdir(root,{recursive:true,mode:0o700});
 await syncDirectory(DATA_DIR);
 if(fs.existsSync(dst)){
  // Crash after atomic directory rename but before the database acknowledgement.
  await validateCommitted(m.id,fingerprint,total+headerSize);
  return;
 }
 const disk=await fsp.statfs(root);
 if(disk.bavail*disk.bsize<total+256*1024*1024)throw new Error("磁盘空间不足，原始录音分片仍保留。");
 await fsp.rm(tmp,{recursive:true,force:true}); // Only the incomplete private staging directory.
 await fsp.mkdir(tmp,{mode:0o700});
 try{
  const hash=createHash("sha256");
  const takes:Take[]=[];
  const gaps:Gap[]=[];
  let end=0,at=0;
  const f=await fsp.open(path.join(tmp,"recording.wav"),"wx",0o600);
  const append=async(b:Buffer)=>{hash.update(b);await writeAll(f,b,at);at+=b.length;};
  try{
    await append(wavHeader(total));
    for(const t of tracks){
      if(!t.size_bytes)continue;
      assertIdle();
      const start=Math.max(0,t.start_offset_ms),durationMs=t.size_bytes/bytesPerMs;
      if(start>end+2)gaps.push({fromMs:end,toMs:start});
      end=Math.max(end,start+durationMs);
      const take:Take={trackId:t.id,meetingStartMs:start,durationMs,wavOffset:at,size:t.size_bytes,chunks:[]};
      for(const c of t.chunks){
        assertIdle();
        const b=await fsp.readFile(chunkPath(t.id,c.idx));
        const digest=sha(b);
        if(b.length!==c.size_bytes||(c.sha256&&c.sha256!==digest))throw new Error("原始音频分片未通过校验，未生成完整档案。");
        take.chunks.push({index:c.idx,wavOffset:at,size:b.length,sha256:digest});
        await append(b);
      }
      takes.push(take);
    }
    const stopOffset=Math.max(0,m.stopped-m.started);
    if(stopOffset>end+2)gaps.push({fromMs:end,toMs:stopOffset});
    if(at!==total+headerSize)throw new Error("封存长度与原始分片不一致。");
    await f.sync();
  }finally{await f.close();}
  const manifest:ArchiveManifest={formatVersion:1,meetingId:m.id,sourceFingerprint:fingerprint,audioFile:"recording.wav",
   sampleRate:16000,channels:1,bitsPerSample:16,wavBytes:at,wavSha256:hash.digest("hex"),timeline:"concatenated-captured-audio-no-inserted-silence",
   interrupted:!!m.interrupted,meetingStartedAt:m.started,meetingStoppedAt:m.stopped,gaps,takes,sealedAt:Date.now()};
  const j=await fsp.open(path.join(tmp,"manifest.json"),"wx",0o600);
  try{await j.writeFile(JSON.stringify(manifest,null,2)+"\n");await j.sync();}finally{await j.close();}
  await syncDirectory(tmp);
  assertIdle();
  await fsp.rename(tmp,dst); // WAV and manifest become visible together.
  await syncDirectory(root);
 }catch(e){
  await fsp.rm(tmp,{recursive:true,force:true}).catch(()=>undefined);
  throw e;
 }
}
let running=false;
export async function sealNextRecording(){
 if(running||captureOpen())return;
 const m=db.prepare(`SELECT m.id,m.started,m.stopped,m.interrupted FROM local_meetings m
 LEFT JOIN local_audio_archives a ON a.meeting_id=m.id
 WHERE m.stopped IS NOT NULL AND (a.status IS NULL OR a.status='sealing')
 AND EXISTS (SELECT 1 FROM tracks t WHERE t.recording_id=m.id AND t.mime_type=? AND t.size_bytes>0)
 AND NOT EXISTS (SELECT 1 FROM tracks t WHERE t.recording_id=m.id AND t.mime_type=? AND (t.status<>'ready' OR t.final_chunk_count IS NULL))
 ORDER BY m.stopped DESC LIMIT 1`).get(mono,mono) as Meeting|undefined;
 if(!m)return;
 running=true;
 try{mark(m.id,"sealing");await seal(m);mark(m.id,"ready");}
 catch(e){
  if(e instanceof ArchiveDeferred)return;
  const code=(e as NodeJS.ErrnoException).code;
  const message=code==="ENOSPC"?"磁盘空间不足，录音分片仍保留。"
    :code==="ENOENT"?"有原始音频分片不在磁盘，无法封存。"
    :e instanceof Error&&/^[\u3400-\u9fff]/.test(e.message)?e.message:"录音封存失败，原始分片仍保留。";
  mark(m.id,"failed",message);
 }finally{running=false;}
}
const archives=new Map<string,{id:string,parts:Map<number,Part>}>();
/** Fall back to the sealed source when a temporary PCM chunk is no longer present. */
export function readSealedChunk(meetingId:string,trackId:string,idx:number):Buffer|undefined{
 if(archiveStatus(meetingId)?.status!=="ready")return;
 let record=archives.get(trackId);
 if(!record||record.id!==meetingId){
  const take=archiveManifest(meetingId).takes.find(t=>t.trackId===trackId);
  if(!take)return;
  record={id:meetingId,parts:new Map(take.chunks.map(c=>[c.index,c]))};
  if(archives.size>=24)archives.delete(archives.keys().next().value!);
  archives.set(trackId,record);
 }
 const part=record.parts.get(idx);
 if(!part||!Number.isSafeInteger(part.size)||part.size<=0||part.size>96000||!Number.isSafeInteger(part.wavOffset)||part.wavOffset<44)return;
 const fd=fs.openSync(archiveFile(meetingId,"wav"),"r");
 try{
  const b=Buffer.alloc(part.size);
  let n=0;
  while(n<b.length){
    const read=fs.readSync(fd,b,n,b.length-n,part.wavOffset+n);
    if(!read)break;
    n+=read;
  }
  if(n!==b.length||sha(b)!==part.sha256)throw Object.assign(new Error("封存的录音未通过分片校验。"),{code:"AUDIO_CHECKSUM"});
  return b;
 }finally{fs.closeSync(fd);}
}
