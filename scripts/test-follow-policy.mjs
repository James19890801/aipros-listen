import assert from "node:assert/strict";
const {ownerMention,verifiedOwnerMention,notice,narrowCandidates}=await import(
 "../server/"+(process.env.TRIBUTARY_TEST_DIST||"dist")+"/lib/follow-policy.js");
const owner="member_test";
const mentions=ownerMention(owner);
assert.equal(verifiedOwnerMention(owner,mentions),true);
for(const wrong of [undefined,[],ownerMention("other"),[...mentions,...mentions],[{target_id:owner,target_type:"AGENT"}]]){
 assert.equal(verifiedOwnerMention(owner,wrong),false);
}
assert.ok(notice(owner).startsWith("@"+owner+" "));
assert.throws(()=>ownerMention("user @other"));
const targets=[
 {kind:"item",title:"Report",summary:"Download",description:"private",comments:["private"]},
 {kind:"task",title:"Tests",description:"Verify format"},
 {kind:"item",title:"Unrelated",description:"private"}
];
const result=await narrowCandidates(targets,async(stage,batch)=>{
 assert.ok(!JSON.stringify(batch).includes("private"));
 if(stage==="titles"){
   assert.equal(batch.length,3);
   assert.ok(batch.every(x=>Object.keys(x).sort().join()==="key,kind,title"));
   return [1,2];
 }
 assert.equal(batch.length,2);
 assert.equal(batch[0].summary,"Download");
 assert.equal(batch[1].description,"Verify format");
 return [2];
});
assert.deepEqual(result.map(x=>x.key),[2]);
await assert.rejects(narrowCandidates(targets,async()=>[42]));
console.log("PASS progressive disclosure, description fallback and owner mention validation");
