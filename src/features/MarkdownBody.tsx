import {memo} from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

function linkUrl(value:string):string{
  try{const url=new URL(value);return ['https:','http:','mailto:'].includes(url.protocol)&&!url.username&&!url.password?value:'';}catch{return '';}
}
/** Presentation only: source text, saved messages and citation locators stay literal. */
export const MarkdownBody=memo(function MarkdownBody({text}:{text:string}){
  return <div className="markdown-body"><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml urlTransform={(url,key)=>key==='href'?linkUrl(url):''} components={{
    a:({href,children,title})=>href?<a href={href} title={title} target="_blank" rel="noopener noreferrer">{children}</a>:<span>{children}</span>,
    img:({alt})=><span className="muted">{alt?`[Image: ${alt}]`:'[Image]'}</span>,
    pre:({children})=><pre tabIndex={0} aria-label="Code block">{children}</pre>,
    table:({children})=><div className="markdown-table" tabIndex={0} role="region" aria-label="Table"><table>{children}</table></div>,
  }}>{text}</ReactMarkdown></div>;
});
