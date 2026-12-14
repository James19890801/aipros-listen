import assert from 'node:assert/strict';
const dir=process.env.TRIBUTARY_TEST_DIST||'dist';
const {buildEdition}=await import('../server/'+dir+'/lib/meeting-editions.js');
const {AssistantNoResult}=await import('../server/'+dir+'/lib/meeting-assistant.js');
const raw=[{at:0,text:'决定周五发布。'},{at:90000,text:'不可用的原始内容'.repeat(400)}];
let active=0,peak=0;
const roles=new Set(),progress=[];
async function run(role,prompt){
 roles.add(role);
 if(role==='transcript'){
  if(prompt.includes('不可用'))throw new AssistantNoResult('fixture');
  return JSON.stringify([{n:1,text:raw[0].text,topic:'发布决定'}]);
 }
 assert(!prompt.includes('不可用'));
 active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,5));active--;
 if(role==='card')return JSON.stringify({title:'产品发布安排',abstract:'周五发布。'});
 if(role==='chapters')return JSON.stringify([{start:1,title:'发布决定',summary:'周五发布。'}]);
 return role==='overview'?'发布概况':'## 发布安排\n周五发布。';
}
const edition=await buildEdition(raw,false,'',run,v=>progress.push(v));
assert.equal(roles.size,5);assert.equal(peak,4);
assert.equal(progress.at(-1),'并行生成 · 4/4');
assert.equal(edition.transcript[1].text,raw[1].text);
assert.equal(edition.transcript[1].original,true);
assert.equal(edition.chapters[0].at,0);
await assert.rejects(buildEdition(raw.slice(1),false,'',run,()=>{}),/未能完成整理/);
console.log('PASS five document roles, parallel fan-out, time mapping, partial and all-failed transcript safeguards');
