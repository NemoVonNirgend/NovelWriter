/** P08: deterministic, author-accepted heading promotion. The repository
 * derives every mutation from committed prose; callers never supply replacement
 * scene documents. This module also defines the project-local undo receipt. */
import { blocksFromDoc, inlineTextOf, parseDoc, validateDocumentProfile } from './editorProjection';
import type { TiptapNode } from './editorProjection';
import type { Chapter, JobSpec, Project, Scene } from './types';

export const CHAPTER_BOUNDARY_VERSION = 1;
export const CHAPTER_OPERATION_LIMIT = 500;
export type BoundaryMode = 'retitle' | 'move_scene' | 'split_scene';
export interface ChapterBoundaryRequest {
  operation_id: string;
  scene_id: string;
  expected_revision: number;
  expected_structure_revision: number;
  heading_block_id: string;
  expected_title: string;
  new_chapter_id: string;
  new_scene_id: string;
  empty_block_id: string;
  job: JobSpec;
}
export interface UndoChapterBoundaryRequest {
  operation_id: string;
  expected_structure_revision: number;
  job: JobSpec;
}
export interface ChapterBoundaryOutcome {
  operation_id: string;
  mode: BoundaryMode;
  active_scene_id: string;
  source_revision: number;
  structure_revision: number;
  focus_block_id: string;
  reconciled?: boolean;
}
export interface ScenePlacement { scene_id:string; chapter_id:string; title:string; order_index:number }
export interface BoundaryLayout { chapters:Chapter[]; scenes:ScenePlacement[] }
export interface BoundaryRevision { scene_id:string; revision:number; content_hash:string|null }
export interface ChapterOperation {
  version:1; project_id:string; operation_id:string; state:'applied'|'undone';
  created_at:number; undone_at:number|null; undone_structure_revision:number|null;
  request:ChapterBoundaryRequest; mode:BoundaryMode; chapter_id:string; active_scene_id:string;
  before:BoundaryLayout; after:BoundaryLayout; affected_after:BoundaryRevision[];
  applied_structure_revision:number; source_before_revision:number;
  source_before_hash:string; source_after_revision:number; focus_block_id:string;
  undo_source_revision:number|null;
}
export interface ChapterOperationSummary {
  operation_id:string; title:string; mode:BoundaryMode; state:'applied'|'undone';
  created_at:number; source_scene_id:string; source_before_revision:number;
  source_before_hash:string; heading_block_id:string; chapter_id:string;
  active_scene_id:string; applied_structure_revision:number;
  can_undo:boolean; undo_blocked_reason:string|null;
}
export type BoundaryState = {project:Project;chapters:Chapter[];scenes:Scene[]};
export interface ChapterBoundaryPreview {
  mode:BoundaryMode; title:string; source_scene_id:string; source_chapter_id:string;
  heading_block_id:string; block_index:number; prefix_blocks:number; suffix_blocks:number;
  following_scene_ids:string[]; following_scene_titles:string[];
  heading_has_marks:boolean; will_create_empty_paragraph:boolean;
}
export interface ChapterBoundaryPlan extends ChapterBoundaryPreview {
  chapter_id:string; active_scene_id:string; before:BoundaryLayout;
  after:BoundaryLayout; source_json:string; tail_json:string|null;
  focus_block_id:string; affected_scene_ids:string[];
}
const fail=(message:string):never=>{throw new Error(`validation: chapter boundary: ${message}`);};
export function boundaryCanonical(value:unknown):string {
  const sort=(v:unknown):unknown=>Array.isArray(v)?v.map(sort):v&&typeof v==='object'
    ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sort((v as Record<string,unknown>)[k])])):v;
  return JSON.stringify(sort(value));
}
export function recognizedChapterTitle(text:string):boolean {
  return /^(?:chapter\s+(?:\d+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten)\b[^\r\n]*|prologue|epilogue)$/i.test(text.trim());
}
/** H1 text or a recognizable complete chapter line. A hard break is not a
 * chapter title, and unsupported block shapes are never silently flattened. */
export function chapterHeadingTitle(node:TiptapNode|undefined):string|null {
  if(!node||!['paragraph','heading'].includes(node.type))return null;
  const raw=inlineTextOf(node);
  if(/[\r\n\u0000-\u001f]/.test(raw))return null;
  const text=raw.trim();
  if(!text||text.length>300)return null;
  if(node.type==='heading'&&Number(node.attrs?.level??2)===1)return text;
  return recognizedChapterTitle(text)?text:null;
}
function checkedDoc(json:string):TiptapNode {
  const doc=parseDoc(json);if(!doc)fail('invalid document');
  let problems;try{problems=validateDocumentProfile(doc!);}catch{fail('invalid document shape');}
  if(problems!.length||!doc!.content?.length)fail('unsupported or empty document profile');
  return doc!;
}
export function boundaryLayout(state:BoundaryState):BoundaryLayout {
  const chapterIds=new Set(state.chapters.filter(c=>!c.deleted).map(c=>c.chapter_id));
  const chapters=state.chapters.filter(c=>!c.deleted).map(c=>({...c})).sort((a,b)=>a.chapter_id.localeCompare(b.chapter_id));
  const scenes=state.scenes.filter(s=>!s.deleted).map(s=>{
    if(!chapterIds.has(s.chapter_id))fail('live scene has no live chapter');
    return {scene_id:s.scene_id,chapter_id:s.chapter_id,title:s.title,order_index:s.order_index};
  }).sort((a,b)=>a.scene_id.localeCompare(b.scene_id));
  return {chapters,scenes};
}
export function previewChapterBoundary(state:BoundaryState,sceneId:string,headJson:string,blockId:string):ChapterBoundaryPreview {
  const scene=state.scenes.find(s=>s.scene_id===sceneId&&!s.deleted);
  const chapter=scene&&state.chapters.find(c=>c.chapter_id===scene.chapter_id&&!c.deleted);
  if(!scene||!chapter||chapter.project_id!==state.project.project_id)fail('source is not in the open book');
  const doc=checkedDoc(headJson),blocks=doc.content!;
  const index=blocks.findIndex(b=>b.attrs?.id===blockId);if(index<0)fail('heading is no longer present');
  const title=chapterHeadingTitle(blocks[index]);if(!title)fail('choose a complete chapter line or a single-line H1 heading');
  const siblings=state.scenes.filter(s=>!s.deleted&&s.chapter_id===scene!.chapter_id).sort((a,b)=>a.order_index-b.order_index||a.scene_id.localeCompare(b.scene_id));
  if(new Set(siblings.map(s=>s.order_index)).size!==siblings.length)fail('ambiguous scene order');
  const liveChapters=state.chapters.filter(c=>!c.deleted);
  if(new Set(liveChapters.map(c=>c.order_index)).size!==liveChapters.length)fail('ambiguous chapter order');
  const sourceIndex=siblings.findIndex(s=>s.scene_id===sceneId);
  const following=siblings.slice(sourceIndex+1);
  const mode:BoundaryMode=index>0?'split_scene':sourceIndex>0?'move_scene':'retitle';
  return {mode,title:title!,source_scene_id:sceneId,source_chapter_id:scene!.chapter_id,heading_block_id:blockId,block_index:index,
    prefix_blocks:index,suffix_blocks:blocks.length-index-1,following_scene_ids:following.map(s=>s.scene_id),following_scene_titles:following.map(s=>s.title),
    heading_has_marks:!!blocks[index].content?.some(n=>n.marks?.length),will_create_empty_paragraph:index===blocks.length-1};
}
function id(value:unknown):value is string {return typeof value==='string'&&value.length>0&&value.length<=200&&!/[\u0000-\u001f]/.test(value);}
export function validateBoundaryRequest(r:ChapterBoundaryRequest):void {
  if(!r||typeof r!=='object'||Array.isArray(r))fail('invalid request');
  const allowed=['operation_id','scene_id','expected_revision','expected_structure_revision','heading_block_id','expected_title','new_chapter_id','new_scene_id','empty_block_id','job'];
  if(Object.keys(r).some(k=>!allowed.includes(k)))fail('unknown request field');
  for(const key of ['operation_id','scene_id','heading_block_id','new_chapter_id','new_scene_id','empty_block_id'] as const)if(!id(r[key]))fail(`invalid ${key}`);
  if(new Set([r.operation_id,r.new_chapter_id,r.new_scene_id,r.empty_block_id]).size!==4)fail('new identities must be distinct');
  if(!Number.isSafeInteger(r.expected_revision)||r.expected_revision<1||!Number.isSafeInteger(r.expected_structure_revision)||r.expected_structure_revision<1)fail('invalid expected revision');
  if(typeof r.expected_title!=='string'||!r.expected_title||r.expected_title.length>300)fail('invalid title');
  if(!r.job||typeof r.job!=='object'||Object.keys(r.job).some(k=>!['job_id','task','provider_id','prompt_version','schema_version','order_sensitive'].includes(k)))fail('invalid job');
  for(const key of ['job_id','task','provider_id','prompt_version','schema_version'] as const)if(!id(r.job[key]))fail(`invalid job ${key}`);
  if(typeof r.job.order_sensitive!=='boolean')fail('invalid job scope');
}
export function validateUndoBoundaryRequest(r:UndoChapterBoundaryRequest):void {
  if(!r||typeof r!=='object'||Object.keys(r).some(k=>!['operation_id','expected_structure_revision','job'].includes(k)))fail('invalid undo request');
  validateBoundaryRequest({operation_id:r.operation_id,scene_id:'source',expected_revision:1,expected_structure_revision:r.expected_structure_revision,
    heading_block_id:'heading',expected_title:'Chapter',new_chapter_id:'validation-chapter',new_scene_id:'validation-scene',empty_block_id:'validation-empty',job:r.job});
}
/** Pure plan, rerun at the trusted repository boundary after the UI has
 * flushed its draft. The only removed block is the expressly promoted title. */
export function planChapterBoundary(state:BoundaryState,r:ChapterBoundaryRequest):ChapterBoundaryPlan {
  validateBoundaryRequest(r);
  if(state.project.structure_revision!==r.expected_structure_revision)throw new Error('stale structure: chapter preview changed');
  const scene=state.scenes.find(s=>s.scene_id===r.scene_id&&!s.deleted);
  if(!scene||scene.revision!==r.expected_revision||!scene.head_json||!scene.content_hash)throw new Error('stale write: chapter source changed');
  const preview=previewChapterBoundary(state,r.scene_id,scene.head_json,r.heading_block_id);
  if(preview.title!==r.expected_title)fail('chapter title changed; review the preview again');
  const allIds=new Set([...state.chapters.map(c=>c.chapter_id),...state.scenes.map(s=>s.scene_id)]);
  for(const s of state.scenes.filter(s=>!s.deleted&&s.head_json))for(const b of blocksFromDoc(checkedDoc(s.head_json!)))allIds.add(b.uid);
  for(const key of ['new_chapter_id','new_scene_id','empty_block_id'] as const)if(allIds.has(r[key]))fail('new identity already exists');
  assertUniqueBoundaryBlocks(state.scenes);
  const before=boundaryLayout(state),after=structuredClone(before);
  const body=checkedDoc(scene.head_json),blocks=body.content!;
  const suffix=blocks.slice(preview.block_index+1);
  const remainder:TiptapNode={...body,content:suffix.length?suffix:[{type:'paragraph',attrs:{id:r.empty_block_id}}]};
  const sourceDoc=preview.mode==='split_scene'?{...body,content:blocks.slice(0,preview.block_index)}:remainder;
  const targetChapter=preview.mode==='retitle'?scene.chapter_id:r.new_chapter_id;
  const activeScene=preview.mode==='split_scene'?r.new_scene_id:scene.scene_id;
  const chapter=after.chapters.find(c=>c.chapter_id===scene.chapter_id)!;
  if(preview.mode==='retitle')chapter.title=preview.title;
  else {
    const ordered=after.chapters.sort((a,b)=>a.order_index-b.order_index);
    ordered.splice(ordered.findIndex(c=>c.chapter_id===chapter.chapter_id)+1,0,{chapter_id:r.new_chapter_id,project_id:state.project.project_id,title:preview.title,order_index:0,deleted:false});
    ordered.forEach((c,i)=>{c.order_index=i;});
    if(preview.mode==='split_scene')after.scenes.push({scene_id:r.new_scene_id,chapter_id:targetChapter,title:'Scene 1',order_index:0});
    else {const source=after.scenes.find(s=>s.scene_id===scene.scene_id)!;source.chapter_id=targetChapter;source.order_index=0;}
    preview.following_scene_ids.forEach((sid,i)=>{const s=after.scenes.find(x=>x.scene_id===sid)!;s.chapter_id=targetChapter;s.order_index=i+1;});
    after.scenes.filter(s=>s.chapter_id===scene.chapter_id).sort((a,b)=>a.order_index-b.order_index).forEach((s,i)=>{s.order_index=i;});
  }
  after.chapters.sort((a,b)=>a.chapter_id.localeCompare(b.chapter_id));after.scenes.sort((a,b)=>a.scene_id.localeCompare(b.scene_id));
  return {...preview,chapter_id:targetChapter,active_scene_id:activeScene,before,after,source_json:boundaryCanonical(sourceDoc),
    tail_json:preview.mode==='split_scene'?boundaryCanonical(remainder):null,focus_block_id:String(remainder.content![0].attrs!.id),
    affected_scene_ids:[scene.scene_id,...(preview.mode==='split_scene'?[r.new_scene_id]:[]),...preview.following_scene_ids]};
}
export function assertUniqueBoundaryBlocks(scenes:Scene[]):void {
  const seen=new Set<string>();
  for(const scene of scenes.filter(s=>!s.deleted&&s.head_json))for(const block of blocksFromDoc(checkedDoc(scene.head_json!))){
    if(seen.has(block.uid))fail('duplicate live block identity; source was not changed');seen.add(block.uid);
  }
}
export function undoBoundaryReason(state:BoundaryState,op:ChapterOperation):string|null {
  if(op.project_id!==state.project.project_id)return 'This boundary belongs to a different book.';
  if(op.state==='undone')return 'This boundary has already been undone.';
  if(state.project.structure_revision!==op.applied_structure_revision)return 'The book structure changed after this operation. No newer structure will be overwritten.';
  if(boundaryCanonical(boundaryLayout(state))!==boundaryCanonical(op.after))return 'Chapter or scene titles, membership, or order changed after this operation.';
  for(const expected of op.affected_after){const current=state.scenes.find(s=>!s.deleted&&s.scene_id===expected.scene_id);
    if(!current||current.revision!==expected.revision||current.content_hash!==expected.content_hash)return 'An affected scene has newer writing. It will not be overwritten. The original snapshot is still available.';}
  return null;
}
export function summarizeChapterOperation(state:BoundaryState,op:ChapterOperation):ChapterOperationSummary {
  const reason=undoBoundaryReason(state,op);
  return {operation_id:op.operation_id,title:op.request.expected_title,mode:op.mode,state:op.state,created_at:op.created_at,source_scene_id:op.request.scene_id,
    source_before_revision:op.source_before_revision,source_before_hash:op.source_before_hash,heading_block_id:op.request.heading_block_id,chapter_id:op.chapter_id,
    active_scene_id:op.active_scene_id,applied_structure_revision:op.applied_structure_revision,can_undo:reason===null,undo_blocked_reason:reason};
}
/** Retry identity excludes the new analysis job nonce, but never the accepted
 * manuscript version or chapter transformation. */
export function sameBoundaryRequest(a:ChapterBoundaryRequest,b:ChapterBoundaryRequest):boolean {
  const {job:aj,...aa}=a;const {job:bj,...bb}=b;void aj;void bj;
  return boundaryCanonical(aa)===boundaryCanonical(bb);
}
