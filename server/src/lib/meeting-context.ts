// Only owner-scoped, earlier meetings may be passed to this selector.
type Past={title:string;abstract:string;started:number};
export type Background={terms:string[];sources:Past[]};
const tokens=(s:string)=>new Set((s.normalize("NFKC").match(/[A-Za-z][\w-]{2,28}|[\p{Script=Han}]+/gu)??[]).flatMap(w=>
  /^[a-z]/i.test(w)?[w.toLowerCase()]:Array.from({length:Math.max(0,w.length-3)},(_,i)=>w.slice(i,i+4))));
const vague=/会议|讨论|评审|计划|项目|进展|方案|测试|同步|问题|需要|时间|我们|可以|然后|这个|那个|大家|今天|明天|一下|工作|安排|后续|录音|进行|没有|总结|确认|处理|这边/;
export function related(title:string,speech:string,past:Past[]):Background{
 const current=tokens(title+" "+speech.slice(0,30000)),subject=tokens(title);
 const scores=past.filter(p=>p.abstract&&p.title&&!/试音|试录|无实质|无明确议题/.test(p.title)).map(p=>{
   const matches=[...tokens(p.title+" "+p.abstract)].filter(x=>!vague.test(x)&&current.has(x)&&!["the","and","http","https","com","this"].includes(x));
   const strong=matches.some(x=>subject.has(x)&&tokens(p.title).has(x));
   return {p,score:matches.length+(strong?3:0),matches};
 }).filter(x=>x.score>=3).sort((a,b)=>b.score-a.score||b.p.started-a.p.started).slice(0,2);
 const sources=scores.map(({p})=>({started:p.started,title:p.title.slice(0,48),abstract:p.abstract.slice(0,120)}));
 const terms=[...new Set(scores.flatMap(({p,matches})=>(p.title+" "+p.abstract).match(/[A-Za-z][A-Za-z0-9-]{2,23}/g)?.filter(x=>matches.includes(x.toLowerCase()))??[]))].slice(0,8);
 return {terms,sources};
}
export const changedFacts=(a:string,b:string)=>{
 const numbers=(s:string)=>(s.normalize("NFKC").match(/\d+(?:\.\d+)?%?/g)??[]).join("/");
 // Preserve each negative, including a second one in the same paragraph.
 const neg=(s:string)=>(s.normalize("NFKC").toLowerCase().match(/不|没|勿|未|否|禁止|取消|暂停|暂缓|无须|无需|严禁|拒绝|\b(?:no|never|not|without|cannot)\b|n['’]t\b/g)??[]).join("/");
 return numbers(a)!==numbers(b)||neg(a)!==neg(b);
};
