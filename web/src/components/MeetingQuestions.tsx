import {readAnswer,type History,type PartialAnswer} from "../lib/question-stream";
import {MeetingFollow} from "./MeetingFollow";
import {readMeeting} from "../lib/meeting-reads";
import {TopicMap,type Chapters,type MapResponse} from "./TopicMap";
import {Glyph} from "./ListeningControls";
import {tr} from "../lib/listening-locale";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { MeetingSummary } from "./MeetingSummary";

type Insight={id:number;at:number;focus:string;text:string};
type Feed={items:Insight[];pending:boolean;failed?:boolean};
export type Prefs={enabled:boolean;focus:string;seconds:number;position:"top"|"bottom"};
const fmt=(at:number)=>new Date(at).toISOString().slice(at>=3600000?11:14,19);
export function Spark(){
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
    <path d="M10 3c1.4 6 2.3 7.2 8.5 9-6.2 1.8-7.1 3-8.5 9-1.4-6-2.3-7.2-8.5-9C7.7 10.2 8.6 9 10 3Z"/>
    <path d="M19 1c.7 3 1 3.5 4 4.4C20 6.2 19.7 7 19 10c-.7-3-1-3.8-4-4.6C18 4.5 18.3 4 19 1Z"/>
  </svg>;
}
function focusLabel(focus:string){
  const preset=(["关键结论","待办与分工","分歧与风险","值得追问"] as const).find(v=>v===focus);
  return preset?tr(preset):focus;
}
const settingsURL="/api/local/insight-settings";
export function InsightPreferences({prefs,save,close}:{prefs:Prefs;save:(p:Prefs)=>void;close:()=>void}){
  const presets=["关键结论","待办与分工","分歧与风险","值得追问"] as const;
  const [custom,setCustom]=useState(!!prefs.focus&&!presets.some(p=>p===prefs.focus));
  const [customText,setCustomText]=useState(custom?prefs.focus:"");
  const [draft,set]=useState({...prefs,focus:prefs.focus||presets[0]});
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const el=ref.current!;el.showModal();return ()=>el.close();},[]);
  async function submit(e:FormEvent){
    e.preventDefault();setBusy(true);
    try{save(await api<Prefs>(settingsURL,{timeout:12000,body:{...draft,focus:draft.focus.trim()||prefs.focus}}));close();}
    catch{setError(tr("设置未保存，请检查连接后重试。"));setBusy(false);}
  }
  return <dialog className="lt-config lt-insight-dialog" ref={ref} onCancel={close} aria-label={tr("实时洞察设置")} onClick={e=>{if(e.target===ref.current)close();}}>
    <form onSubmit={submit}>
      <header><h2><Spark/>{tr("实时洞察")}</h2><button type="button" aria-label={tr("关闭设置")} onClick={close}><Glyph icon="close"/></button></header>
      <div className="lt-switchline"><div><strong>{tr("录音时自动洞察")}</strong><p>{tr("有新发言时更新洞察和脉络。")}</p></div>
        <button type="button" role="switch" aria-label={tr("录音时自动洞察")} aria-checked={draft.enabled} onClick={()=>set({...draft,enabled:!draft.enabled})}/></div>
      <fieldset hidden={!draft.enabled} disabled={!draft.enabled}>
        <label>{tr("关注方向")}</label>
        <div className="lt-choices">{presets.map(v=>
          <button key={v} type="button" aria-pressed={!custom&&draft.focus===v} onClick={()=>{setCustom(false);set({...draft,focus:v});}}>{tr(v)}</button>)}</div>
        {custom?<input aria-label={tr("自定义关注方向")} autoFocus maxLength={180} required={draft.enabled} placeholder={tr("例如，关注客户的购买顾虑")} value={draft.focus} onChange={e=>{setCustomText(e.target.value);set({...draft,focus:e.target.value});}}/>:
        <button className="lt-custom" type="button" onClick={()=>{setCustom(true);set({...draft,focus:customText});}}>{tr("＋ 自定义关注方向")}</button>}
        <label>{tr("更新间隔")}</label>
        <div className="lt-choices">{[30,60,120,300].map(v=>
          <button key={v} type="button" aria-pressed={draft.seconds===v} onClick={()=>set({...draft,seconds:v})}>{v<60?tr("30 秒"):v/60+(" "+tr("分钟"))}</button>)}</div>
        <label>{tr("浮层位置")}</label>
        <div className="lt-positions">{(["top","bottom"] as const).map(p=>
          <button key={p} type="button" aria-pressed={draft.position===p} onClick={()=>set({...draft,position:p})}>
            {p==="top"?tr("顶部"):tr("底部")}</button>)}</div>
      </fieldset>
      {error&&<p role="alert">{error}</p>}
      <footer><button type="button" onClick={close}>{tr("取消")}</button><button type="submit" disabled={busy||(draft.enabled&&!draft.focus.trim())}>{tr("保存设置")}</button></footer>
    </form>
  </dialog>;
}

function citations(answer:string){
  return [...new Set(Array.from(answer.matchAll(/\b(\d{2}):([0-5]\d):([0-5]\d)\b/g),
    ([,h,m,s])=>(Number(h)*3600+Number(m)*60+Number(s))*1000))].slice(0,5);
}
type Props={map:MapResponse;chapters?:Chapters;quote?:{text:string};drafts:Map<string,string>;id:string;live:boolean;hasText:boolean;prefs:Prefs;open:boolean;jump:(at:number)=>void;toggle:(value:boolean)=>void};
export function MeetingQuestions({map,chapters,quote,drafts,id,live,hasText,prefs,open,toggle,jump}:Props){
  const [feed,setFeed]=useState<Feed>({items:[],pending:false});
  const [history,setHistory]=useState<History>();
  const [reload,reloadHistory]=useState(0);
  const [readError,setReadError]=useState(false);
  const [showPrompts,setShowPrompts]=useState(false);
  const [sent,setSent]=useState("");
  const [partial,setPartial]=useState<PartialAnswer>();
  const active=useRef<AbortController|undefined>(undefined);
  const stick=useRef(true);
  useEffect(()=>()=>active.current?.abort(),[]);
  const [draft,setDraft]=useState(()=>drafts.get(id)??"");
  useEffect(()=>{if(draft)drafts.set(id,draft);else drafts.delete(id);},[draft,drafts,id]);
  const [error,setError]=useState("");
  const [section,setSection]=useState<"qa"|"feed"|"map"|"follow">(()=>{
    try{const [last,tab]=JSON.parse(localStorage.getItem("lingting.lastRail")||"[]");
      if(last===id&&["qa","feed","map","follow"].includes(tab))return tab;}catch{}
    return "qa";
  });
  useEffect(()=>{if(open)try{localStorage.setItem("lingting.lastRail",JSON.stringify([id,section]))}catch{}},[section,id,open]);
  const [choice,choose]=useState<{name:string;at:number}>();
  const [hidden,setHidden]=useState(0);
  const [pinned,setPinned]=useState<Insight>();
  const rail=useRef<HTMLElement>(null);
  const end=useRef<HTMLDivElement>(null);
  const field=useRef<HTMLTextAreaElement>(null);
  const base="/api/local/meetings/"+encodeURIComponent(id);
  const host=document.getElementById("lt-shelf");
  const previousQuote=useRef<Props["quote"]>(undefined);
  useEffect(()=>{
    if(!quote||previousQuote.current===quote)return;
    previousQuote.current=quote;
    setSection("qa");
    setDraft(value=>[value,"“"+quote.text+"”\n"].filter(Boolean).join("\n"));
    requestAnimationFrame(()=>{const el=field.current;if(el){el.focus({preventScroll:true});el.setSelectionRange(el.value.length,el.value.length)}});
  },[quote]);
  const busy=!!sent||!!history?.pending||!!partial;
  useEffect(()=>{
    function quickAsk(e:KeyboardEvent){
      if(e.defaultPrevented||e.isComposing||e.repeat||e.altKey||e.shiftKey||!(e.metaKey||e.ctrlKey)||e.key!=="/")return;
      if(document.querySelector("dialog[open],.lt-templates,details[open],[role=menu]"))return;
      e.preventDefault();toggle(true);setSection("qa");setShowPrompts(false);
      requestAnimationFrame(()=>field.current?.focus({preventScroll:true}));
    }
    document.addEventListener("keydown",quickAsk);
    return ()=>document.removeEventListener("keydown",quickAsk);
  },[toggle]);
  useEffect(()=>readMeeting<Feed>(base+"/insights",data=>{
    setFeed(data);
    if(live&&prefs.enabled)return 4000;
    if(data.pending)return 2500;
  },()=>setFeed(f=>({...f,pending:false,failed:true}))),[base,live,prefs.enabled]);
  useEffect(()=>{
    if(!open||sent)return;
    const controller=new AbortController();
    const {signal}=controller;
    async function load(){
      try{
        const snapshot=await api<History>(base+"/questions",{timeout:7500});
        if(signal.aborted||active.current)return;
        setHistory(snapshot);setReadError(false);setPartial(undefined);
        if(snapshot.pending){
          const result=await readAnswer(base+"/questions",undefined,p=>{if(!signal.aborted)setPartial(p);},signal);
          if(!signal.aborted){setHistory(result);setPartial(undefined);setError("");}
        }
      }catch{
        if(!signal.aborted){setPartial(undefined);setReadError(true);}
      }
    }
    void load();
    return ()=>controller.abort();
  },[open,base,sent,reload]);
  useEffect(()=>{if(open&&section==="qa")stick.current=true;},[open,section]);
  useEffect(()=>{
    if(open&&section==="qa"){
      if(stick.current&&(history?.turns.length||busy))end.current?.scrollIntoView({block:"nearest"});
      if(!busy&&document.activeElement?.closest(".lt-ticker,.lt-ai"))field.current?.focus({preventScroll:true});
    }
  },[open,section,history,sent,busy,partial]);
  useEffect(()=>{
    if(!open)return;
    const previous=document.activeElement as HTMLElement|null;
    const media=matchMedia("(max-width:799px)");
    const reader=rail.current?.parentElement?.querySelector<HTMLElement>(".ears-current");
    function overlay(){
      if(reader)reader.inert=media.matches;
      if(media.matches&&!rail.current?.contains(document.activeElement))rail.current?.focus({preventScroll:true});
    }
    function escape(e:KeyboardEvent){
      if(!e.defaultPrevented&&e.key==="Escape"&&!e.isComposing&&!document.querySelector("dialog[open],details[open]")&&(media.matches||rail.current?.contains(e.target as Node)))toggle(false);
    }
    overlay();media.addEventListener("change",overlay);
    document.addEventListener("keydown",escape);
    return ()=>{
      if(reader)reader.inert=false;
      media.removeEventListener("change",overlay);document.removeEventListener("keydown",escape);
      if(previous?.isConnected&&document.activeElement===document.body)previous.focus({preventScroll:true});
    };
  },[open,toggle]);
  async function ask(value:string,fromDraft=false){
    const question=value.trim();if(!question||busy||active.current||!hasText)return;
    setShowPrompts(false);
    if(question.length>2000){setError(tr('问题过长，请精简后发送。'));return;}
    toggle(true);setSection("qa");setReadError(false);setSent(question);setError("");if(fromDraft)setDraft("");
    const controller=new AbortController();
    active.current=controller;stick.current=true;setPartial(undefined);
    const timer=setTimeout(()=>controller.abort(),220000);
    try{
      const result=await readAnswer(base+"/questions",question,setPartial,controller.signal);
      setHistory(result);
    }catch(e){
      setError(e instanceof Error&&e.name==="Error"?e.message:tr("问答连接中断，请重试"));
      setDraft(old=>old||question);
    }finally{
      clearTimeout(timer);active.current=undefined;setPartial(undefined);setSent("");
    }
  }
  function follow(i:Insight){
    void ask((tr("展开")+" ")+fmt(i.at)+(" "+tr("的洞察，给出原文依据和建议追问。")+"\n")+i.text);
  }
  const openQuestions=map.graph?.topics.filter(t=>t.question).length??0;
  const last=pinned??feed.items.at(-1);
  const visible=live&&prefs.enabled&&last&&last.id>hidden;
  const suggestions=[live?tr("刚才讨论了哪些重点？"):tr("用三句话回顾这场会议"),tr("还有哪些风险没解决？"),live?tr("接下来值得追问什么？"):tr("我们做了哪些决定？"),tr("谁负责什么，何时完成？")];
  const promptIcons=["notes","risk",live?"chat":"decision","tasks"] as const;
  const prompts=<div className="lt-prompts">{suggestions.map((q,i)=><button type="button" key={q} disabled={!hasText||busy} onClick={()=>void ask(q)}><Glyph icon={promptIcons[i]}/>{q}<span aria-hidden="true"><Glyph icon="forward"/></span></button>)}</div>;
  return <>
    {host&&visible&&createPortal(<div className={"lt-float "+prefs.position}
      onMouseEnter={()=>setPinned(last)} onMouseLeave={()=>setPinned(undefined)}>
      <button type="button" className="lt-ticker" onFocus={()=>setPinned(last)} onBlur={()=>setPinned(undefined)} disabled={busy||!hasText} onClick={()=>follow(last)} title={last.text+(" "+tr("· 点击继续追问"))}>
        <span className="lt-gem" aria-hidden="true" key={"motion"+last.id}><Spark/><i/></span><span className="lt-ticker-copy" key={last.id} aria-live="polite">
          <strong>{tr("实时洞察")} <time>{fmt(last.at)}</time></strong><span>{last.text}</span></span>
        <span className="lt-expand">{busy?tr("回答中"):tr("追问")} ↗</span>
      </button>
      <button type="button" aria-label={tr("收起这条洞察")} data-hint={tr("收起这条洞察")} className="lt-dismiss" onClick={()=>{setHidden(last.id);setPinned(undefined);}}>×</button>
    </div>,host)}
    {open&&<>
      <button className="lt-backdrop" aria-label={tr("收起问答面板")} onClick={()=>toggle(false)}/>
      <aside ref={rail} tabIndex={-1} className="lt-assistant" aria-label={tr("会议助手")}>
        <header><div className="lt-sections"><button aria-pressed={section==="qa"} onClick={()=>setSection("qa")}>{tr("问本场")}</button>
          <button aria-pressed={section==="feed"} onClick={()=>setSection("feed")}>{tr("洞察")}</button>
          <button aria-pressed={section==="map"} className="lm-tab" data-hint={tr("会议脉络")} onClick={()=>setSection("map")}>{tr("脉络")}{openQuestions>0&&section!=="map"&&<b aria-label={tr("待澄清")+" "+openQuestions}/>}</button>
          <button aria-pressed={section==="follow"} onClick={()=>setSection("follow")}>{tr("跟进")}</button>
        </div>
          <button aria-label={tr("关闭问答")} data-hint={tr("关闭问答")} onClick={()=>toggle(false)}>×</button></header>
        {section==="qa"?<>
          <div key="answers" className="lt-conversation" aria-live="polite" aria-busy={busy}
            onScroll={e=>{const box=e.currentTarget;stick.current=box.scrollHeight-box.scrollTop-box.clientHeight<48;}}>
            {history&&!history.turns.length&&!busy&&<div className="lt-suggestions"><div className="lt-gem"><Spark/></div>
              <h3>{live?tr("刚才聊到哪了？"):tr("想回顾哪一点？")}</h3>
              <p>{live?tr("随时提问，跟上讨论，也可以回看刚才的原话。"):tr("问决定、查分工，点击回答里的时间就能回到原话。")}</p>
              {prompts}</div>}
            {history?.turns.map((t,i)=><div key={i}><p className="lt-mine">{t.question}</p><MeetingSummary value={t.answer}/>{citations(t.answer).map(at=><button className="lt-source" key={at} onClick={()=>jump(at)}>{tr("查看原文 ·")} {fmt(at)}</button>)}</div>)}
            {(sent||partial)&&<p className="lt-mine">{sent||partial?.question}</p>}
            {partial?.text&&<div className="lt-streaming"><MeetingSummary value={partial.text}/></div>}
            {busy&&!partial?.text&&!readError&&<p role="status" className="lt-wait">{tr("正在核对本场原文…")}</p>}
            {readError&&<p role="status">{tr("未能读取问答。")} <button onClick={()=>reloadHistory(n=>n+1)}>{tr("重新加载")}</button></p>}
            {error&&<p role="alert" className="text-rec">{error}</p>}<div ref={end}/>
          </div>
          {!!history?.turns.length&&!busy&&<div className="lt-quick">
            <button type="button" aria-expanded={showPrompts} onClick={()=>setShowPrompts(v=>!v)}><Spark/>{tr("常用问题")}<Glyph icon="next"/></button>
            {showPrompts&&<><p>{tr("仅根据本场已转写内容回答")}</p>{prompts}</>}
          </div>}
          <form onSubmit={e=>{e.preventDefault();void ask(draft,true);}}>
            <textarea ref={field} placeholder={tr("输入关于本场会议的问题…")} aria-label={tr("问题")} aria-keyshortcuts="Meta+/ Control+/" rows={1} maxLength={2000} value={draft}
              onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229){e.preventDefault();void ask(draft,true);}}}/>
            <div><span>{draft.length>2000?tr("问题过长，请精简后发送。"):hasText?tr("仅根据本场已转写内容回答"):live?tr("等待第一句原文后即可提问"):tr("转写暂不可用")}</span>{hasText&&!draft&&<kbd aria-hidden="true">⌘ /</kbd>}<button aria-label={tr("发送问题")} data-hint={tr("发送问题 ↵")} disabled={!hasText||busy||!draft.trim()||draft.length>2000}><Glyph icon="send"/></button></div>
          </form>
        </>:section==="follow"?<MeetingFollow key={base} base={base} live={live} jump={jump}/>:section==="map"?<TopicMap choice={choice} choose={choose} data={map} chapters={chapters} feed={feed.items} live={live} enabled={prefs.enabled} busy={busy||!hasText} jump={jump} ask={q=>void ask(q)}/>:<div key="feed" className="lt-conversation">
          {feed.pending&&<p className="lt-wait">{tr("正在整理新洞察…")}</p>}
          {live&&feed.failed&&<p>{tr("暂时无法生成洞察，稍后自动重试。")}</p>}
          {!feed.items.length&&<p className="lt-wait">{live?(prefs.enabled?tr("有新的讨论进展时，洞察会出现在这里。"):tr("可在设置中开启实时洞察。")):tr("本场没有保存的洞察。")}</p>}
          {[...feed.items].reverse().map(i=><div className="lt-feed-item" key={i.id}>
            <small>{focusLabel(i.focus)}</small><p>{i.text}</p><div><button className="lt-source" data-hint={tr("查看原文 ·")+" "+fmt(i.at)} onClick={()=>jump(i.at)}>{tr("查看原文")}</button><button disabled={busy||!hasText} onClick={()=>follow(i)}>{tr("追问 ↗")}</button></div></div>)}
        </div>}
      </aside>
    </>}
  </>;
}
