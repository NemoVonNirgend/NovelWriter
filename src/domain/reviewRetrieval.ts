/** Explainable local retrieval, not model inference. Full prose never leaves
 * this module. Selecting a candidate is separate from authorizing a review. */
import { latestSummary, sortedScenes } from './workspace';
import type { AuthorWorkspace, ReviewMode } from './workspace';
import type { ProjectState } from './types';
export interface RankedScene {scene_id:string;score:number;reasons:string[];characters:number;chapter_id:string}
export const REVIEW_LIMITS={scenes:12,characters:80000};
const stop=new Set('the a an and or but to of for in on with from at as is was were be been it this that he she they his her their had has have not so do did into about which you your i we me my our them then there'.split(' '));
const terms=(s:string)=>[...new Set((s.toLocaleLowerCase().match(/[\p{L}\p{N}_]{2,}/gu)??[]).filter(t=>!stop.has(t)))];
export function rankReviewScenes(state:ProjectState,w:AuthorWorkspace,focusId:string|null,query:string,mode:ReviewMode):RankedScene[]{
  const scenes=sortedScenes(state).filter(s=>s.revision>0&&s.content_hash),order=new Map(scenes.map((s,i)=>[s.scene_id,i]));
  const focus=scenes.find(s=>s.scene_id===focusId),explicit=terms(query).slice(0,80);
  const focusWords=focus?terms(`${focus.title} ${latestSummary(state,focus)??''} ${w.scene_notes.find(n=>n.scene_id===focusId)?.purpose??''}`).slice(0,30):[];
  const wanted=[...new Set([...explicit,...focusWords])];
  const documents=new Map(scenes.map(s=>[s.scene_id,terms(`${s.title} ${s.plain_text??''} ${latestSummary(state,s)??''} ${w.scene_notes.find(n=>n.scene_id===s.scene_id)?.author_summary??''}`)]));
  const frequency=new Map(wanted.map(t=>[t,[...documents.values()].filter(x=>x.includes(t)).length]));
  const entities=(sid:string)=>new Set(state.supports.filter(x=>x.scene_id===sid&&!x.stale).map(x=>state.facts.find(f=>f.fact_id===x.fact_id)?.subject_entity_id).filter((x):x is string=>!!x));
  const focusEntities=focusId?entities(focusId):new Set<string>();
  const direct=new Map<string,string[]>();
  if(focusId)for(const link of w.links.filter(l=>l.accepted&&(l.from_scene_id===focusId||l.to_scene_id===focusId))){const id=link.from_scene_id===focusId?link.to_scene_id:link.from_scene_id;direct.set(id,[...(direct.get(id)??[]),link.kind.replaceAll('_',' ')]);}
  const focusThreads=new Set(w.beats.filter(b=>b.scene_id===focusId&&b.accepted&&b.thread_id).map(b=>b.thread_id));
  return scenes.map(s=>{
    const docTerms=documents.get(s.scene_id)!,hits=wanted.filter(t=>docTerms.includes(t));
    let score=hits.reduce((n,t)=>n+Math.log(1+(scenes.length+1)/((frequency.get(t)??0)+1))*(explicit.includes(t)?2:0.6),0);const reasons:string[]=[];
    if(hits.length)reasons.push(`Local text / notes match: ${hits.slice(0,6).join(', ')}`);
    if(s.scene_id===focusId){score+=1000;reasons.push('Current focus scene');}
    if(direct.has(s.scene_id)){score+=40;reasons.push(`Recorded connection: ${direct.get(s.scene_id)!.join(', ')}`);}
    const overlap=[...entities(s.scene_id)].filter(x=>focusEntities.has(x));if(overlap.length){score+=Math.min(18,overlap.length*6);reasons.push(`${overlap.length} shared extracted character/place/item identities`);}
    if(w.beats.some(b=>b.accepted&&b.scene_id===s.scene_id&&focusThreads.has(b.thread_id))){score+=20;reasons.push('Kept beat in the same narrative thread');}
    if(focusId&&order.has(focusId)&&Math.abs(order.get(s.scene_id)!-order.get(focusId)!)<=1&&s.scene_id!==focusId){score+=6;reasons.push('Adjacent in manuscript order');}
    if(mode==='pacing'&&w.beats.some(b=>b.scene_id===s.scene_id&&b.accepted&&b.status==='resolved')){score+=3;reasons.push('Contains an author-marked resolution');}
    return {scene_id:s.scene_id,chapter_id:s.chapter_id,score,reasons,characters:s.plain_text?.length??0};
  }).sort((a,b)=>b.score-a.score||(order.get(a.scene_id)!-order.get(b.scene_id)!));
}
export function chooseReviewPack(ranked:RankedScene[],pinned:string[]=[]):{sceneIds:string[];omitted:string[];characters:number}{
  const selected:string[]=[],omitted:string[]=[];let characters=0;
  const order=[...pinned.map(id=>ranked.find(s=>s.scene_id===id)).filter((x):x is RankedScene=>!!x),...ranked.filter(s=>!pinned.includes(s.scene_id)&&s.score>0)];
  for(const candidate of order){if(selected.includes(candidate.scene_id))continue;
    if(selected.length>=REVIEW_LIMITS.scenes||characters+candidate.characters>REVIEW_LIMITS.characters){omitted.push(candidate.scene_id);continue;}
    selected.push(candidate.scene_id);characters+=candidate.characters;
  }return {sceneIds:selected,omitted,characters};
}
export interface ReviewBatch {sceneIds:string[];characters:number;overlapId:string|null}
/** Bounded reading-order batches, each authorized separately. A single
 * over-limit scene is reported, never silently truncated or counted as read. */
export function planReviewBatches(state:ProjectState):{batches:ReviewBatch[];oversized:string[]}{
  const scenes=sortedScenes(state).filter(s=>s.revision>0&&s.content_hash),batches:ReviewBatch[]=[],oversized:string[]=[];let ids:string[]=[],chars=0,overlap:string|null=null;
  const finish=()=>{if(ids.length)batches.push({sceneIds:[...ids],characters:chars,overlapId:overlap});};
  for(const s of scenes){const size=s.plain_text?.length??0;if(size>REVIEW_LIMITS.characters){oversized.push(s.scene_id);continue;}
    if(ids.length&&(ids.length>=REVIEW_LIMITS.scenes||chars+size>REVIEW_LIMITS.characters)){
      finish();const previous=scenes.find(x=>x.scene_id===ids.at(-1))!;const pSize=previous.plain_text?.length??0;
      if(pSize+size<=REVIEW_LIMITS.characters){ids=[previous.scene_id];chars=pSize;overlap=previous.scene_id;}else {ids=[];chars=0;overlap=null;}
    }
    ids.push(s.scene_id);chars+=size;
  }finish();return {batches,oversized};
}
export function reviewCoverage(state:ProjectState,w:AuthorWorkspace,mode:ReviewMode){
  const scenes=sortedScenes(state).filter(s=>s.revision>0&&s.content_hash),current=new Set<string>(),historical=new Set<string>();
  for(const run of w.review_runs.filter(r=>r.mode===mode&&r.outcome==='completed'))for(const source of run.sources){
    historical.add(source.scene_id);if(run.structure_revision===state.project.structure_revision&&scenes.some(s=>s.scene_id===source.scene_id&&s.revision===source.revision&&s.content_hash===source.content_hash))current.add(source.scene_id);
  }
  return {total:scenes.length,current:current.size,changed:scenes.filter(s=>historical.has(s.scene_id)&&!current.has(s.scene_id)).length,unread:scenes.filter(s=>!historical.has(s.scene_id)).length};
}
