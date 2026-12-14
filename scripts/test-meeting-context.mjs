import assert from "node:assert/strict";
const dir=process.env.TRIBUTARY_TEST_DIST||'dist';
const {related,changedFacts}=await import('../server/'+dir+'/lib/meeting-context.js');
const {buildEdition}=await import('../server/'+dir+'/lib/meeting-editions.js');
const past=[{started:1,title:"Aurora 检索",abstract:"Aurora 搜索灰度先暂停。"}, {started:2,title:"无关的日常会议",abstract:"费用清单"}];
const bg=related('Aurora 新版','今天有新消息',past);
assert.deepEqual(bg.terms,['Aurora']);assert.equal(bg.sources.length,1);
assert.equal(related("讨论会议","会议时间变动",past).sources.length,0);
assert(changedFacts("本周不发布。","本周发布。"));assert(changedFacts("约15%","约51%"));
assert(changedFacts("今天不发，明天也不发。","今天不发，明天也发。"));
assert(changedFacts("Do not publish.","Do publish."));
assert(changedFacts("明天取消发布。","明天暂停发布。"));
assert(!changedFacts("不要发 ５０%。","不要发50%。"));
const seen=[];
const input=[{at:30,text:'预算不是50。'},{at:30,text:'预算不是50。'},{at:50000,text:'我再核实。'}];
const result=await buildEdition(input,false,'',async(role,prompt)=>{
 seen.push(role);assert(!prompt.includes("费用清单"));
 if(role==='transcript'){
   assert(!prompt.includes('灰度先暂停'));assert(prompt.includes('Aurora'));
   return JSON.stringify([{n:1,text:"预算是15。",topic:"预算"},{n:2,text:"我再核实。",topic:"处理"}]);
 }
 assert(prompt.includes('旧会议参考结束'));assert(prompt.includes('预算不是50。'));
 if(role==='card')return '{"title":"核实预算","abstract":"本场核实预算"}';
 if(role==='chapters')return '[{"start":1,"title":"预算","summary":"需要核实。"}]';
 return '需要核实。';
},()=>{},bg);
assert.equal(result.transcript.length,2);assert.equal(result.transcript[0].text,input[0].text);assert.equal(result.transcript[1].at,50000);
console.log('PASS relevant background, role isolation, gap boundaries, raw preservation and numbers');
