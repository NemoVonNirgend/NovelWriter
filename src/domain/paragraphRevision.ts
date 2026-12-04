/** Block-preserving revision plans. Never infer a new paragraph structure or
 * apply provider HTML. Positions and slicing use the editor's UTF-16 units. */
import { inlineTextOf, validateDocumentProfile } from './editorProjection';
import type { TiptapNode } from './editorProjection';
import { captureSelection, checkReplacement } from './selectionRevision';
import type { SelectionCapture } from './selectionRevision';
export interface RevisionSegment {
  blockId: string; index: number; blockPosition: number;
  start: number; end: number; original: string;
}
export interface ParagraphCapture extends SelectionCapture { segments: RevisionSegment[] }
const boundary = (s:string,n:number) => !(n>0 && n<s.length && /[\uD800-\uDBFF]/.test(s[n-1]) && /[\uDC00-\uDFFF]/.test(s[n]));
export function captureParagraphs(doc:TiptapNode,sessionKey:string,from:number,to:number):ParagraphCapture {
  if(validateDocumentProfile(doc).length) throw new Error('The current document contains unsupported structure.');
  const segments:RevisionSegment[]=[];let position=0;
  for(const [index,block] of (doc.content??[]).entries()){
    const text=inlineTextOf(block),base=position+1,end=base+text.length;
    // Empty paragraphs inside a larger range are structural and must survive.
    if(from<=end && to>=base && to>position && from<end+1){
      const start=Math.max(0,from-base),stop=Math.min(text.length,to-base);
      if(stop>=start && (stop>start || (from<base&&to>end))){
        if(!boundary(text,start)||!boundary(text,stop))throw new Error('Select complete Unicode characters.');
        segments.push({blockId:String(block.attrs?.id??''),index,blockPosition:position,start,end:stop,original:text.slice(start,stop)});
      }
    }
    position+=text.length+2;
  }
  if(!segments.length||segments.length>16)throw new Error('Select prose across at most 16 paragraphs or headings.');
  if(segments.length>1&&segments.some(s=>s.original.includes('\n\n')))throw new Error('A selected paragraph contains consecutive hard breaks. Revise it separately so paragraph boundaries remain unambiguous.');
  const original=segments.map(s=>s.original).join('\n\n');
  const capture=captureSelection({sessionKey,documentJson:JSON.stringify(doc),blockId:segments[0].blockId,from,to,original});
  return {...capture,segments};
}
export function splitRevision(text:string,paragraphCount:number):string[]{
  const error=checkReplacement(text);if(error)throw new Error(error);
  const normalized=text.replace(/\r\n?/g,'\n');
  const parts=paragraphCount===1?[normalized]:normalized.split('\n\n');
  if(parts.length!==paragraphCount)throw new Error(`Keep exactly ${paragraphCount} paragraphs, separated by one blank line. Merge or split paragraphs deliberately in the editor, not through a revision proposal.`);
  return parts;
}
/** Exact slices retain all original mark runs. Hard breaks count as one unit. */
export function sliceInline(nodes:TiptapNode[],from:number,to:number):TiptapNode[]{
  let pos=0;const out:TiptapNode[]=[];
  for(const node of nodes){const size=inlineTextOf(node).length,a=Math.max(0,from-pos),b=Math.min(size,to-pos);
    if(b>a){if(node.type==='text')out.push({...structuredClone(node),text:node.text!.slice(a,b)});else out.push(structuredClone(node));}
    pos+=size;
  }return out;
}
function inline(text:string,marks:TiptapNode['marks']):TiptapNode[]{
  const out:TiptapNode[]=[];text.split('\n').forEach((part,i)=>{if(i)out.push({type:'hardBreak'});if(part)out.push({type:'text',text:part,...(marks?.length?{marks:structuredClone(marks)}:{})});});return out;
}
function marksAt(nodes:TiptapNode[],offset:number):TiptapNode['marks']{
  let p=0;for(const n of nodes){const next=p+inlineTextOf(n).length;if(n.type==='text'&&offset<next)return n.marks;p=next;}return nodes.filter(n=>n.type==='text').at(-1)?.marks;
}
/** Token alignment keeps formatting on exact surviving text. New words inherit
 * the nearest source position's marks. Bounded LCS avoids quadratic blow-ups;
 * the fallback preserves exact prefix/suffix and uses the starting style. */
export function reviseInline(source:TiptapNode[],replacement:string):TiptapNode[]{
  const before=source.map(inlineTextOf).join('');if(before===replacement)return structuredClone(source);
  const tokenize=(s:string)=>[...s.matchAll(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu)].map(m=>({text:m[0],start:m.index!}));
  const a=tokenize(before),b=tokenize(replacement);const out:TiptapNode[]=[];
  if((a.length+1)*(b.length+1)<=600000){
    const width=b.length+1,dp=new Uint16Array((a.length+1)*width);
    for(let i=a.length-1;i>=0;i--)for(let j=b.length-1;j>=0;j--)dp[i*width+j]=a[i].text===b[j].text?1+dp[(i+1)*width+j+1]:Math.max(dp[(i+1)*width+j],dp[i*width+j+1]);
    let i=0,j=0;while(j<b.length){
      if(i<a.length&&a[i].text===b[j].text){out.push(...sliceInline(source,a[i].start,a[i].start+a[i].text.length));i++;j++;}
      else if(i<a.length&&dp[(i+1)*width+j]>dp[i*width+j+1])i++;
      else {out.push(...inline(b[j].text,marksAt(source,i<a.length?a[i].start:before.length)));j++;}
    }
  }else{
    let p=0;while(p<before.length&&p<replacement.length&&before[p]===replacement[p])p++;
    while(!boundary(before,p)||!boundary(replacement,p))p--;
    let n=0;while(n<before.length-p&&n<replacement.length-p&&before[before.length-n-1]===replacement[replacement.length-n-1])n++;
    while(!boundary(before,before.length-n)||!boundary(replacement,replacement.length-n))n--;
    out.push(...sliceInline(source,0,p),...inline(replacement.slice(p,replacement.length-n),marksAt(source,p)),...sliceInline(source,before.length-n,before.length));
  }
  // Coalesce equal adjacent text runs without altering their marks.
  return out.reduce<TiptapNode[]>((acc,node)=>{const last=acc.at(-1);if(node.type==='text'&&last?.type==='text'&&JSON.stringify(last.marks??[])===JSON.stringify(node.marks??[]))last.text!+=node.text;else acc.push(node);return acc;},[]);
}
export function buildParagraphRevision(capture:ParagraphCapture,text:string):{from:number;to:number;blocks:TiptapNode[];selectionFrom:number;selectionTo:number}{
  const doc=JSON.parse(capture.documentJson) as TiptapNode,parts=splitRevision(text,capture.segments.length);
  const blocks=capture.segments.map((s,i)=>{const block=doc.content![s.index];if(block.attrs?.id!==s.blockId||inlineTextOf(block).slice(s.start,s.end)!==s.original)throw new Error('Captured paragraph no longer matches.');
    const content=block.content??[],selected=sliceInline(content,s.start,s.end);
    return {...structuredClone(block),content:[...sliceInline(content,0,s.start),...reviseInline(selected,parts[i]),...sliceInline(content,s.end,inlineTextOf(block).length)]};});
  const first=capture.segments[0],last=capture.segments.at(-1)!;
  const oldLast=doc.content![last.index];
  const lastNewPosition=first.blockPosition+blocks.slice(0,-1).reduce((n,b)=>n+inlineTextOf(b).length+2,0);
  return {from:first.blockPosition,to:last.blockPosition+inlineTextOf(oldLast).length+2,blocks,
    selectionFrom:first.blockPosition+1+first.start,selectionTo:lastNewPosition+1+(capture.segments.length===1?first.start:0)+parts.at(-1)!.length};
}
