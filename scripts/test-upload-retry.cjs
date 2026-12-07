/* Tests shipped TypeScript uploader logic with explicit simulated server/IDB failures. */
const assert=require("node:assert/strict");
const fs=require("node:fs"),vm=require("node:vm");
const {createRequire}=require("node:module");
const ts=createRequire(process.cwd()+"/web/package.json")("typescript");
const code=ts.transpileModule(fs.readFileSync("web/src/lib/recorder/upload-manager.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
class ApiError extends Error{constructor(status){super(String(status));this.status=status;}}
async function run(mode){
 const blobs=new Map([[0,new Blob(["correct bytes"])]]);
 const actions=[];
 const chunkStore={
  async getChunk(_id,i){return blobs.get(i)??null;},
  async updateTrack(_id,patch){actions.push("persist");return patch;},
  async listChunkIndices(){return [...blobs.keys()];},
  async deleteChunk(_id,i){actions.push("discard");blobs.delete(i);},
  async deleteTrack(){actions.push("cleanup");}
 };
 const deps={
  chunkStore,
  async api(url){
   if(url.endsWith("/status"))return {receivedChunks:[0]};
   if(url.endsWith("/finalize")){actions.push("finalize");if(mode==="finalConflict")throw new ApiError(409);return {};}
   throw Error("unexpected API");
  }
 };
 const mod={exports:{}};
 let tries=0;
 const context={exports:mod.exports,require:(id)=>id==="./chunk-store"?{chunkStore}:{api:deps.api,ApiError},
  Blob,AbortSignal,setTimeout:(fn)=>setTimeout(fn,0),
  fetch:async(_url,req)=>{
   assert.equal(await req.body.text(),"correct bytes");
   assert.equal(blobs.size,1);
   actions.push("put");
   if(mode==="collision")return {status:409,ok:false};
   if(mode==="lostAck"&&tries++===0)throw new Error("response dropped after receiving bytes");
   return {status:200,ok:true};
  }
 };
 vm.runInNewContext(code,context);
 const U=mod.exports.TrackUploader;
 let health;
 const u=new U({localId:"local",serverTrackId:"track",participantToken:"synthetic",finalChunkCount:1,finalized:false},{onHealth:h=>{health=h.state;}});
 await u.resume();
 for(let i=0;i<25&&!["failed","complete"].includes(health);i++)await new Promise(r=>setTimeout(r,10));
 if(mode==="collision"){
   assert.equal(health,"failed");assert.deepEqual(actions,["put"]);assert.equal(blobs.size,1);
 }else if(mode==="finalConflict"){
   assert.equal(health,"failed");assert.deepEqual(actions,["put","discard","finalize"]);
 }else{
   assert.equal(health,"complete");assert.deepEqual(actions,mode==="lostAck"?["put","put","discard","finalize","cleanup"]:["put","discard","finalize","cleanup"]);
 }
}
(async()=>{for(const k of ["collision","lostAck","finalConflict","confirmed"])await run(k);console.log("PASS IndexedDB recovery revalidates equal indices, retains bytes on collision, retries missing acknowledgments, and stops on definitive finalize conflict.");})().catch(e=>{console.error(e);process.exit(1);});
