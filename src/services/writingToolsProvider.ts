import type { ChapterSynthesis, MechanicsRun, SynthesisPoint, WritingContext } from '../domain/writingTools';
import { validateWritingRecords } from '../domain/writingTools';
import type { EvidenceAnchor } from '../domain/types';
import { isRecord, parseChatResponse } from './chatResponse';
import type { ChatResponse } from './chatResponse';
export interface WritingToolsRequest {context:WritingContext;automatic:boolean;signal:AbortSignal}
export type WritingToolsReply={kind:'mechanics';run:MechanicsRun}|{kind:'chapter_summary';summary:ChapterSynthesis};
const id=()=>crypto.randomUUID();
const obj=(x:unknown):Record<string,unknown>=>{if(!isRecord(x))throw new Error('Invalid writing-assistance response.');return x;};
const text=(x:unknown,max:number):string=>{if(typeof x!=='string'||x.length>max||x.includes('\0'))throw new Error('Invalid response text.');return x;};
const list=(x:unknown,max:number):unknown[]=>{if(!Array.isArray(x)||x.length>max)throw new Error('Invalid response list.');return x;};
function anchor(value:unknown,c:WritingContext):EvidenceAnchor{
  const q=obj(value),sid=text(q.scene_id,200),bid=text(q.block_id,200),quote=text(q.exact_quote,2000),prefix=text(q.prefix,1000),suffix=text(q.suffix,1000);
  const s=c.sources.find(s=>s.scene_id===sid),block=s?.blocks.find(b=>b.id===bid);
  if(!s||!block||!quote)throw new Error('A cited passage was not in this request.');
  const matches:number[]=[];for(let i=0;i<=block.text.length-quote.length;i++)if(block.text.startsWith(quote,i)&&block.text.slice(0,i).endsWith(prefix)&&block.text.slice(i+quote.length).startsWith(suffix))matches.push(i);
  if(matches.length!==1)throw new Error('The proposed source is missing or ambiguous. Nothing was applied.');
  const start=matches[0],end=start+quote.length;const split=(n:number)=>n>0&&n<block.text.length&&/[\uD800-\uDBFF]/.test(block.text[n-1])&&/[\uDC00-\uDFFF]/.test(block.text[n]);if(split(start)||split(end))throw new Error('A quotation split a Unicode character.');return {anchor_id:id(),project_id:c.project_id,scene_id:sid,scene_revision:s.revision,start_block_id:bid,end_block_id:bid,start_utf16:start,end_utf16:start+quote.length,exact_quote:quote,prefix,suffix,source_content_hash:s.content_hash,resolution_status:'exact'};
}
export function parseWritingToolsReply(response:ChatResponse,req:WritingToolsRequest,producer:string):WritingToolsReply{
  const parsed=parseChatResponse(response,180000);
  if(parsed.kind==='error')throw new Error(parsed.message);if(parsed.kind==='declined')throw new Error(parsed.reason);
  const p=parsed.proposal,c=req.context;
  if(p.schema_version!=='writing-tools-1'||p.task!==c.task)throw new Error('Unsupported writing-assistance response.');
  const allowed=c.task==='mechanics'?['schema_version','task','assessment','issues']:['schema_version','task','synopsis','sources','developments','open_questions'];
  if(Object.keys(p).some(k=>!allowed.includes(k)))throw new Error('Unexpected response fields.');
  if(c.task==='mechanics'){
    const s=c.sources[0];const run:MechanicsRun={id:id(),scene_id:s.scene_id,revision:s.revision,content_hash:s.content_hash,provider:producer,created_at:Date.now(),assessment:text(p.assessment,4000),issues:list(p.issues,40).map(value=>{
      const x=obj(value),a=anchor(x.source,c);const replacement=text(x.replacement,2000);
      if(a.scene_id!==s.scene_id||replacement.includes('\n')||a.exact_quote.includes('\n'))throw new Error('Mechanics corrections must stay within a single line.');
      return {id:id(),category:x.category as 'grammar',replacement,explanation:text(x.explanation,2000),source:a,status:'pending'};
    })};
    const ranges=new Set<string>();for(const issue of run.issues){const a=issue.source,key=JSON.stringify([a.start_block_id,a.start_utf16,a.end_utf16,issue.replacement]);if(ranges.has(key))throw new Error('Duplicate correction proposal.');ranges.add(key);}
    validateWritingRecords([run],[]);return {kind:'mechanics',run};
  }
  const sources=(v:unknown)=>{const a=list(v,30).map(x=>anchor(x,c));if(!a.length)throw new Error('A chapter summary needs exact manuscript evidence.');return a;};
  const points=(v:unknown):SynthesisPoint[]=>list(v,20).map(value=>{const x=obj(value);return {text:text(x.text,4000),sources:sources(x.sources)};});
  const summary:ChapterSynthesis={id:id(),chapter_id:c.target_id,provider:producer,created_at:Date.now(),members:c.members,synopsis:text(p.synopsis,12000),sources:sources(p.sources),developments:points(p.developments),open_questions:points(p.open_questions)};
  validateWritingRecords([],[summary]);return {kind:'chapter_summary',summary};
}
