import type { ProjectState, Scene } from './types';
import type { RetrievalBoundary, SourcePassage, PassageSegment } from './sourceRetrieval';
import { requireRetrievalBoundary } from './sourceRetrieval';
import { blocksFromDoc, parseDoc } from './editorProjection';
import { manuscriptSource, spanAt, utf16Boundary } from './sourceContracts';
import { latestSummary } from './workspace';

export type ChapterToolRequest = {kind:'grep';chapter_id:string|null;pattern:string;case_sensitive:boolean;regex?:boolean;cursor:number}|{kind:'read';chapter_id:string;start:number;max_units:number};
export interface ChapterToolResult {request:ChapterToolRequest;passages:SourcePassage[];total:number;next:number|null;scanned_chapters:number;complete:boolean}
export interface ChapterToolCommand {expected:RetrievalBoundary;tool:ChapterToolRequest}
export const chapterToolKey=(t:ChapterToolRequest)=>JSON.stringify(t.kind==='grep'?[t.kind,t.chapter_id,t.pattern,t.case_sensitive,t.regex??false,t.cursor]:[t.kind,t.chapter_id,t.start,t.max_units]);
const bad=(s:string):never=>{throw new Error(`Chapter tools: ${s}`);};
export function validateChapterTool(t:ChapterToolRequest){
  if(!t||typeof t!=='object')bad('missing tool arguments');
  const fields=t.kind==='grep'?['kind','chapter_id','pattern','case_sensitive','regex','cursor']:t.kind==='read'?['kind','chapter_id','start','max_units']:[];
  if(!fields.length||Object.keys(t).some(k=>!fields.includes(k)))bad('unsupported operation');
  if(t.chapter_id!==null&&(typeof t.chapter_id!=='string'||!t.chapter_id||t.chapter_id.length>200))bad('invalid chapter');
  if(t.kind==='grep'){
    if(t.regex!==undefined&&typeof t.regex!=='boolean')bad('regex must be a boolean');
    if(typeof t.pattern!=='string'||!t.pattern.trim()||t.pattern.length>500||t.pattern.includes('\0')||typeof t.case_sensitive!=='boolean'||!Number.isSafeInteger(t.cursor)||t.cursor<0)bad('literal pattern and cursor are required');
  }else if(!t.chapter_id||!Number.isSafeInteger(t.start)||t.start<0||!Number.isSafeInteger(t.max_units)||t.max_units<1||t.max_units>24000)bad('invalid chapter page');
}
function ordered(state:ProjectState,chapterId:string|null){
  const chapters=state.chapters.filter(c=>!c.deleted&&(chapterId===null||c.chapter_id===chapterId)).sort((a,b)=>a.order_index-b.order_index||a.chapter_id.localeCompare(b.chapter_id));
  if(chapterId!==null&&!chapters.length)bad('chapter is unavailable');
  return chapters.flatMap(c=>state.scenes.filter(s=>!s.deleted&&s.chapter_id===c.chapter_id&&s.revision>0&&s.head_json).sort((a,b)=>a.order_index-b.order_index||a.scene_id.localeCompare(b.scene_id)).map(s=>({scene:s,chapter:c,blocks:blocksFromDoc(parseDoc(s.head_json!)!)})));
}
export function chapterCatalogue(state:ProjectState){
  return state.chapters.filter(c=>!c.deleted).sort((a,b)=>a.order_index-b.order_index).map(c=>{
    const scenes=ordered(state,c.chapter_id).map(({scene:s})=>({scene_id:s.scene_id,title:s.title,summary:latestSummary(state,s)?.slice(0,800)??null}));
    const syn=state.workspace?.document.chapter_summaries.filter(x=>x.chapter_id===c.chapter_id).sort((a,b)=>b.created_at-a.created_at)[0];
    return {chapter_id:c.chapter_id,title:c.title,scenes,synopsis:syn?.synopsis.slice(0,2000)??null,synopsis_is_navigation_only:true};
  });
}
function segment(state:ProjectState,s:Scene,block:{uid:string;text:string},start:number,end:number):PassageSegment{
  const span=spanAt(block.text,start,end);
  return {role:'context',text:span.exact_quote,source:manuscriptSource({anchor_id:crypto.randomUUID(),project_id:state.project.project_id,scene_id:s.scene_id,scene_revision:s.revision,start_block_id:block.uid,end_block_id:block.uid,...span,source_content_hash:s.content_hash!,resolution_status:'exact'})};
}
function folded(text:string,sensitive:boolean){
  let value='',offset=0;const starts:number[]=[],ends:number[]=[];
  for(const char of text){const lowered=sensitive?char:char.toLowerCase();for(let i=0;i<lowered.length;i++){starts.push(offset);ends.push(offset+char.length);}value+=lowered;offset+=char.length;}
  return {value,starts,ends};
}
export async function runChapterTool(state:ProjectState,command:ChapterToolCommand):Promise<ChapterToolResult>{
  await requireRetrievalBoundary(state,command.expected);const t=command.tool;validateChapterTool(t);
  const rows=ordered(state,t.chapter_id),passages:SourcePassage[]=[];let total=0;
  if(t.kind==='grep'){
    if(t.regex)bad('Regex chapter search is available in the desktop app. Use literal search in this browser preview.');
    const needle=t.case_sensitive?t.pattern:t.pattern.toLowerCase();
    for(const {scene,chapter,blocks} of rows)for(const block of blocks){
      const f=folded(block.text,t.case_sensitive);let from=0;
      while(from<=f.value.length-needle.length){const at=f.value.indexOf(needle,from);if(at<0)break;from=at+Math.max(1,needle.length);
        const start=f.starts[at],end=f.ends[at+needle.length-1];const index=total++;
        if(index<t.cursor||index>=t.cursor+40)continue;
        const p=segment(state,scene,block,start,end);
        passages.push({candidate_id:`chapter-grep:${scene.scene_id}:${block.uid}:${start}:${end}`,kind:'manuscript',source_id:scene.scene_id,title:`${chapter.title} / ${scene.title}`,currentness:'current',segments:[p],complete_source:false,units:p.text.length});
      }
    }
    const next=t.cursor+passages.length<total?t.cursor+passages.length:null;
    return {request:t,passages,total,next,scanned_chapters:t.chapter_id?1:state.chapters.filter(c=>!c.deleted).length,complete:next===null};
  }
  for(const row of rows)for(const block of row.blocks)total+=block.text.length+2;
  if(t.start>total)bad('chapter page is past the end');
  let end=Math.min(total,t.start+t.max_units),position=0;
  for(const {scene,chapter,blocks} of rows){const segments:PassageSegment[]=[];let complete=true;
    for(const block of blocks){let a=Math.min(block.text.length,Math.max(0,t.start-position)),z=Math.max(0,Math.min(block.text.length,end-position));
      if(!utf16Boundary(block.text,a))a--;if(!utf16Boundary(block.text,z)){z--;end--;}
      if(a>0||z<block.text.length)complete=false;
      while(a<z){let b=Math.min(z,a+4000);if(!utf16Boundary(block.text,b))b--;segments.push(segment(state,scene,block,a,b));a=b;}
      position+=block.text.length+2;
    }
    if(segments.length)passages.push({candidate_id:`chapter-read:${t.chapter_id}:${t.start}:${scene.scene_id}`,kind:'manuscript',source_id:scene.scene_id,title:`${chapter.title} / ${scene.title}`,currentness:'current',segments,complete_source:complete,units:segments.reduce((n,s)=>n+s.text.length,0)});
  }
  return {request:t,passages,total,next:end<total?end:null,scanned_chapters:1,complete:end===total};
}
