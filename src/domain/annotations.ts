import { recordContextIsCurrent } from './referenceLibrary';
/** Current manuscript annotations, never instructions to mutate prose.
 * Historical findings remain inspectable in the notebook, not on live words. */
import type { EvidenceAnchor, ProjectState } from './types';
import type { AuthorWorkspace } from './workspace';
import { blocksFromDoc, parseDoc } from './editorProjection';
import type { AiFinding, EditorialAnnotation } from '../proofreading/types';

export function canonicalDocument(value: unknown): string {
  const sort=(v:unknown):unknown=>Array.isArray(v)?v.map(sort):v&&typeof v==='object'
    ?Object.fromEntries(Object.entries(v as Record<string,unknown>).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,sort(x)])):v;
  return JSON.stringify(sort(value));
}
export function matchesSavedDocument(live:unknown,saved:string|null|undefined):boolean {
  if(!saved)return false;
  try{return canonicalDocument(live)===canonicalDocument(JSON.parse(saved));}catch{return false;}
}
export function exactAnnotation(anchor:EvidenceAnchor,state:ProjectState,sceneId:string):boolean{
  const scene=state.scenes.find(s=>!s.deleted&&s.scene_id===sceneId);
  if(!scene?.head_json||anchor.project_id!==state.project.project_id||anchor.scene_id!==sceneId||anchor.scene_revision!==scene.revision||anchor.source_content_hash!==scene.content_hash||anchor.start_block_id!==anchor.end_block_id)return false;
  const doc=parseDoc(scene.head_json);if(!doc)return false;
  const block=blocksFromDoc(doc).find(b=>b.uid===anchor.start_block_id);
  if(!block||anchor.start_utf16<0||anchor.end_utf16>block.text.length)return false;
  return block.text.slice(anchor.start_utf16,anchor.end_utf16)===anchor.exact_quote&&
    block.text.slice(0,anchor.start_utf16).endsWith(anchor.prefix)&&block.text.slice(anchor.end_utf16).startsWith(anchor.suffix);
}
export function selectCurrentAnnotations(state:ProjectState|null,sceneId:string|null,w:AuthorWorkspace):{ai:AiFinding[];editorial:EditorialAnnotation[]}{
  const result:{ai:AiFinding[];editorial:EditorialAnnotation[]}={ai:[],editorial:[]};
  if(!state||!sceneId)return result;
  const scene=state.scenes.find(s=>!s.deleted&&s.scene_id===sceneId);if(!scene)return result;
  // The latest completed pass is authoritative even if it finds nothing.
  const run=w.mechanics_runs.map((r,index)=>({r,index})).filter(({r})=>r.scene_id===sceneId&&r.revision===scene.revision&&r.content_hash===scene.content_hash)
    .sort((a,b)=>b.r.created_at-a.r.created_at||b.index-a.index)[0]?.r;
  if(run)for(const i of run.issues){const a=i.source;if(i.status!=='pending'||!exactAnnotation(a,state,sceneId))continue;
    result.ai.push({run:run.id,issue:i.id,block:a.start_block_id,quote:a.exact_quote,prefix:a.prefix,suffix:a.suffix,
      start:a.start_utf16,replacement:i.replacement,explanation:i.explanation,category:i.category});
  }
  for(const f of w.findings){if(f.status!=='open'||!recordContextIsCurrent(w,f)||!f.sources.every(a=>exactAnnotation(a,state,a.scene_id)))continue;for(const a of f.sources){if(!exactAnnotation(a,state,sceneId))continue;
    result.editorial.push({finding:f.id,block:a.start_block_id,quote:a.exact_quote,prefix:a.prefix,suffix:a.suffix,start:a.start_utf16,
      message:`${f.title}\n${f.assessment}\n${f.recommendation}`});
  }}
  return result;
}
/** Snapshot guard for an explicitly accepted local correction. A moved card
 * is closed instead of interpreting stale positions as new author consent. */
export function correctionStillCurrent(captured:string,live:unknown,original:string,current:string):boolean{
  try{return matchesSavedDocument(live,captured)&&original.length>0&&current===original;}catch{return false;}
}
