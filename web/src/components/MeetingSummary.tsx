import {tr} from "../lib/listening-locale";
import {type Ref} from "react";
import Markdown, {defaultUrlTransform} from "react-markdown";
import remarkGfm from "remark-gfm";

export function unwrapMarkdown(value:string) {
 // Some models wrap the entire result as one Markdown code block.
 const wrapped=value.trim().match(/^(\x60{3,}|~{3,})[ \t]*(?:markdown|md)[ \t]*\r?\n([\s\S]*?)\r?\n\1[ \t]*$/i);
 return wrapped?.[2]??value;
}

function asRichHtml(element:HTMLElement){
 const clone=element.cloneNode(true) as HTMLElement;
 for(const table of clone.querySelectorAll("table"))table.setAttribute("style","border-collapse:collapse");
 for(const cell of clone.querySelectorAll("td,th"))cell.setAttribute("style","border:1px solid #a5a5a5;padding:6px 9px;text-align:left");
 for(const quote of clone.querySelectorAll("blockquote"))quote.setAttribute("style","border-left:3px solid #aaa;padding-left:12px");
 return clone.innerHTML;
}
export async function copyMeetingText(text:string){
 if(navigator.clipboard?.writeText){try{await navigator.clipboard.writeText(text);return;}catch{/* keyboard fallback */}}
 const focus=document.activeElement as HTMLElement|null;
 const tmp=document.createElement("textarea");
 tmp.value=text;tmp.setAttribute("readonly","");tmp.style.cssText="position:fixed;left:-9999px;top:0";
 document.body.append(tmp);tmp.select();
 try{if(!document.execCommand("copy"))throw new Error("Copy failed");}
 finally{tmp.remove();focus?.focus();}
}

export async function copyMeetingSummary(element:HTMLElement,value:string,raw:boolean){
 if(raw){await copyMeetingText(value);return tr("已复制 Markdown");}
 const plain=element.innerText;
 if(navigator.clipboard?.write&&typeof ClipboardItem!=="undefined"){
   try {
     await navigator.clipboard.write([new ClipboardItem({
       "text/html":new Blob([asRichHtml(element)],{type:"text/html"}),
       "text/plain":new Blob([plain],{type:"text/plain"}),
     })]);
     return tr("已复制全文");
   }catch{/* Fall back to plain text when the host rejects rich clipboard writes. */}
 }
 await copyMeetingText(plain);return tr("已复制全文（纯文本）");
}

export function MeetingSummary({value,paper}:{value:string;paper?:Ref<HTMLDivElement>}){
 return <div className="meeting-summary-doc ears-paper" ref={paper} aria-label={tr("会后总结正文")}>
     <Markdown skipHtml remarkPlugins={[remarkGfm]}
       disallowedElements={["img"]} urlTransform={defaultUrlTransform}
       components={{
         a:({node:_,href,children})=>href?<a href={href} target="_blank" rel="noopener noreferrer">{children}</a>:<span>{children}</span>,
         table:({node:_,children})=><div className="meeting-summary-table"><table>{children}</table></div>,
       }}>
       {unwrapMarkdown(value)}
     </Markdown>
 </div>;
}
