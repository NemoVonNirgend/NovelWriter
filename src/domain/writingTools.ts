/** Provisional writing aids, separate from author canon and the manuscript. */
import type { EvidenceAnchor, ProjectState } from './types';
import { blocksFromDoc, parseDoc } from './editorProjection';
export type WritingTask = 'mechanics' | 'chapter_summary';
export type ToolPermission = 'off' | 'requested' | 'background';
export interface WritingPermissions { mechanics:ToolPermission; chapter_summary:ToolPermission }
export const NO_WRITING_PERMISSIONS:WritingPermissions={mechanics:'off',chapter_summary:'off'};
export interface ToolSource {scene_id:string;revision:number;content_hash:string;title:string;blocks:Array<{id:string;text:string}>}
export interface ChapterMember {scene_id:string;revision:number;content_hash:string|null}
export interface WritingContext {
  project_id:string;task:WritingTask;target_id:string;workspace_revision:number;structure_revision:number;
  sources:ToolSource[];members:ChapterMember[];
}
export interface MechanicsIssue {
  id:string;category:'spelling'|'grammar'|'punctuation'|'duplication';replacement:string;explanation:string;
  source:EvidenceAnchor;status:'pending'|'applied'|'dismissed';
}
export interface MechanicsRun {
  id:string;scene_id:string;revision:number;content_hash:string;provider:string;created_at:number;
  assessment:string;issues:MechanicsIssue[];
}
export interface SynthesisPoint {text:string;sources:EvidenceAnchor[]}
export interface ChapterSynthesis {
  id:string;chapter_id:string;provider:string;created_at:number;members:ChapterMember[];
  synopsis:string;sources:EvidenceAnchor[];developments:SynthesisPoint[];open_questions:SynthesisPoint[];
}
export const MAX_MECHANICS_HISTORY=120;
export const MAX_SYNTHESIS_HISTORY=200;
export function chapterMembers(state:ProjectState,chapterId:string):ChapterMember[]{
  if(!state.chapters.some(c=>c.chapter_id===chapterId&&!c.deleted))return [];
  return state.scenes.filter(s=>!s.deleted&&s.chapter_id===chapterId).sort((a,b)=>a.order_index-b.order_index||a.scene_id.localeCompare(b.scene_id))
    .map(s=>({scene_id:s.scene_id,revision:s.revision,content_hash:s.content_hash}));
}
export function captureWritingContext(state:ProjectState,workspaceRevision:number,task:WritingTask,targetId:string):WritingContext{
  const members=task==='chapter_summary'?chapterMembers(state,targetId):[];
  if(members.length>1000)throw new Error('This chapter exceeds the 1,000-member limit. No prose was sent.');
  const ids=task==='chapter_summary'?members.filter(m=>m.revision>0).map(m=>m.scene_id):[targetId];
  if(!ids.length||ids.length>(task==='mechanics'?1:48))throw new Error('Choose saved prose. Chapter synthesis supports up to 48 saved scenes; it never truncates a chapter.');
  const sources=ids.map(sid=>{
    const s=state.scenes.find(s=>s.scene_id===sid&&!s.deleted);
    if(!s?.head_json||!s.content_hash||s.revision<1)throw new Error('Save this scene before requesting assistance.');
    const doc=parseDoc(s.head_json);if(!doc)throw new Error('The saved scene could not be read.');
    const blocks=blocksFromDoc(doc);if(blocks.length>1000)throw new Error('A scene exceeds the 1,000-block request limit.');
    return {scene_id:sid,revision:s.revision,content_hash:s.content_hash,title:s.title,blocks:blocks.map(b=>({id:b.uid,text:b.text}))};
  });
  const units=sources.reduce((n,s)=>n+s.blocks.reduce((k,b)=>k+b.text.length,0),0);
  if(units>(task==='mechanics'?80000:120000))throw new Error('This saved scope exceeds the request limit. No prose was sent or silently truncated.');
  if(!sources.some(s=>s.blocks.some(b=>b.text.trim())))throw new Error('The selected saved scope has no prose to review.');
  return {project_id:state.project.project_id,task,target_id:targetId,workspace_revision:workspaceRevision,structure_revision:state.project.structure_revision,sources,members};
}
export function contextCurrent(context:WritingContext,state:ProjectState):boolean{
  return context.project_id===state.project.project_id&&context.sources.every(x=>state.scenes.some(s=>!s.deleted&&s.scene_id===x.scene_id&&s.revision===x.revision&&s.content_hash===x.content_hash))&&
    (context.task!=='chapter_summary'||JSON.stringify(chapterMembers(state,context.target_id))===JSON.stringify(context.members));
}
export function synthesisCurrent(run:ChapterSynthesis,state:ProjectState):boolean{
  return run.members.length>0&&JSON.stringify(chapterMembers(state,run.chapter_id))===JSON.stringify(run.members);
}
export function mechanicsCurrent(run:MechanicsRun,state:ProjectState):boolean{
  return state.scenes.some(s=>!s.deleted&&s.scene_id===run.scene_id&&s.revision===run.revision&&s.content_hash===run.content_hash);
}
/** Stable decision key. A moved occurrence with different context is not silently suppressed. */
export function mechanicsDecisionKey(issue:MechanicsIssue):string{
  const a=issue.source;return JSON.stringify([a.scene_id,a.start_block_id,a.exact_quote,a.prefix,a.suffix,issue.category,issue.replacement]);
}
export function keepMechanicsDecisions(run:MechanicsRun,history:MechanicsRun[]):MechanicsRun{
  const decisions=new Map<string,MechanicsIssue['status']>();
  for(const prior of history)for(const issue of prior.issues)decisions.set(mechanicsDecisionKey(issue),issue.status);
  return {...run,issues:run.issues.map(i=>decisions.get(mechanicsDecisionKey(i))==='dismissed'?{...i,status:'dismissed'}:i)};
}
/** Common structural checks. Quote existence is additionally checked against immutable snapshots at storage. */
export function validateWritingRecords(mechanics:unknown,chapters:unknown):void{
  const bad=():never=>{throw new Error('Workspace: invalid writing-assistance history');};
  const obj=(v:unknown):Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:bad();
  const str=(v:unknown,max=12000)=>{if(typeof v!=='string'||v.length>max||v.includes('\0'))bad();};
  const num=(v:unknown,min=0)=>{if(!Number.isSafeInteger(v)||(v as number)<min)bad();};
  const hash=(v:unknown)=>{if(typeof v!=='string'||!/^[a-f0-9]{64}$/.test(v))bad();};
  const anchors=(v:unknown,min=1)=>{if(!Array.isArray(v)||v.length<min||v.length>30)bad();for(const a of v as unknown[]){const r=obj(a);for(const k of ['anchor_id','project_id','scene_id','start_block_id','end_block_id'])str(r[k],200);str(r.exact_quote);if(!r.exact_quote)bad();str(r.prefix,1000);str(r.suffix,1000);num(r.scene_revision,1);num(r.start_utf16);num(r.end_utf16);hash(r.source_content_hash);if(r.start_block_id!==r.end_block_id||(r.end_utf16 as number)-(r.start_utf16 as number)!==(r.exact_quote as string).length)bad();}};
  for(const [rows,limit,kind] of [[mechanics,MAX_MECHANICS_HISTORY,'mechanics'],[chapters,MAX_SYNTHESIS_HISTORY,'chapter']] as const){
    if(!Array.isArray(rows)||rows.length>limit)bad();const ids=new Set<string>();
    for(const raw of rows as unknown[]){const r=obj(raw);str(r.id,200);if(!r.id||ids.has(r.id as string))bad();ids.add(r.id as string);str(r.provider,200);num(r.created_at);
      if(kind==='mechanics'){
        str(r.scene_id,200);num(r.revision,1);hash(r.content_hash);str(r.assessment,4000);
        if(!Array.isArray(r.issues)||r.issues.length>40)bad();const issueIds=new Set<string>();
        for(const value of r.issues as unknown[]){const i=obj(value);str(i.id,200);if(!i.id||issueIds.has(i.id as string))bad();issueIds.add(i.id as string);str(i.replacement,2000);str(i.explanation,2000);
          if(!['spelling','grammar','punctuation','duplication'].includes(i.category as string)||!['pending','applied','dismissed'].includes(i.status as string))bad();
          anchors([i.source]);const a=obj(i.source);if(a.scene_id!==r.scene_id||a.scene_revision!==r.revision||a.source_content_hash!==r.content_hash||/[\r\n]/.test(i.replacement as string)||/[\r\n]/.test(a.exact_quote as string)||a.exact_quote===i.replacement)bad();
        }
      }else{
        str(r.chapter_id,200);str(r.synopsis,12000);anchors(r.sources);
        if(!Array.isArray(r.members)||!r.members.length||r.members.length>1000)bad();const members=new Set<string>();
        for(const value of r.members as unknown[]){const m=obj(value);str(m.scene_id,200);num(m.revision);if(m.revision===0){if(m.content_hash!==null)bad();}else hash(m.content_hash);if(members.has(m.scene_id as string))bad();members.add(m.scene_id as string);}
        for(const key of ['developments','open_questions']){if(!Array.isArray(r[key])||(r[key] as unknown[]).length>20)bad();for(const value of r[key] as unknown[]){const p=obj(value);str(p.text,4000);anchors(p.sources);}}
        const evidence=[...(r.sources as EvidenceAnchor[]),...(r.developments as SynthesisPoint[]).flatMap(p=>p.sources),...(r.open_questions as SynthesisPoint[]).flatMap(p=>p.sources)];
        for(const a of evidence)if(!(r.members as ChapterMember[]).some(m=>m.scene_id===a.scene_id&&m.revision===a.scene_revision&&m.content_hash===a.source_content_hash))bad();
      }
    }
  }
}
export function writingRecordAnchors(mechanics:MechanicsRun[],chapters:ChapterSynthesis[]):EvidenceAnchor[]{
  return [...mechanics.flatMap(r=>r.issues.map(i=>i.source)),...chapters.flatMap(r=>[...r.sources,...r.developments.flatMap(p=>p.sources),...r.open_questions.flatMap(p=>p.sources)])];
}
