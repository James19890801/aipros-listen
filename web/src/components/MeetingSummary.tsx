import {useEffect,useRef,useState} from "react";
import Markdown, {defaultUrlTransform} from "react-markdown";
import remarkGfm from "remark-gfm";
import {Button} from "../components/ui";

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
async function writeText(text:string){
 if(navigator.clipboard?.writeText){try{await navigator.clipboard.writeText(text);return;}catch{/* keyboard fallback */}}
 const focus=document.activeElement as HTMLElement|null;
 const tmp=document.createElement("textarea");
 tmp.value=text;tmp.setAttribute("readonly","");tmp.style.cssText="position:fixed;left:-9999px;top:0";
 document.body.append(tmp);tmp.select();
 try{if(!document.execCommand("copy"))throw new Error("Copy failed");}
 finally{tmp.remove();focus?.focus();}
}

export function MeetingSummary({value}:{value:string}){
 const paper=useRef<HTMLDivElement>(null);
 const [status,setStatus]=useState("");
 const [error,setError]=useState(false);
 useEffect(()=>{setStatus("");setError(false);},[value]);
 async function copy(raw:boolean){
   const el=paper.current;
   if(!el)return;
   setStatus("");setError(false);
   try{
     if(raw){
       await writeText(value);setStatus("已复制 Markdown");return;
     }
     const plain=el.innerText;
     if(navigator.clipboard?.write&&typeof ClipboardItem!=="undefined"){
       try{
         await navigator.clipboard.write([new ClipboardItem({
           "text/html":new Blob([asRichHtml(el)],{type:"text/html"}),
           "text/plain":new Blob([plain],{type:"text/plain"}),
         })]);
         setStatus("已复制全文，支持粘贴格式");return;
       }catch{/* fall back to the entire plain text */}
     }
     await writeText(plain);setStatus("已复制全文（纯文本）");
   }catch{setError(true);setStatus("浏览器未允许复制。仍可选中正文手动复制。");}
 }
 return <div className="mt-4">
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <Button type="button" onClick={()=>void copy(false)}>复制全文</Button>
      <Button type="button" variant="ghost" onClick={()=>void copy(true)}>复制 Markdown</Button>
      <span role={error?"alert":"status"} className={error?"text-xs text-rec":"text-xs text-gray-400"}>{status}</span>
    </div>
    <div className="meeting-summary-doc rounded-xl border border-edge bg-ink/65 p-4 sm:p-6" ref={paper} aria-label="会后总结正文">
     <Markdown skipHtml remarkPlugins={[remarkGfm]}
       disallowedElements={["img"]} urlTransform={defaultUrlTransform}
       components={{
         a:({node:_,href,children})=>href?<a href={href} target="_blank" rel="noopener noreferrer">{children}</a>:<span>{children}</span>,
         table:({node:_,children})=><div className="meeting-summary-table"><table>{children}</table></div>,
       }}>
       {unwrapMarkdown(value)}
     </Markdown>
    </div>
 </div>;
}
