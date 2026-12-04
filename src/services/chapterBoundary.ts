/** P08 foreground orchestration. The caller supplies the existing transition
 * owner: lock the editor, drain its latest draft, then call this with a bound
 * repository. This service never performs an editor write or provider call. */
import { boundaryCanonical, previewChapterBoundary } from '../domain/chapterBoundary';
import type { ChapterBoundaryRequest, ChapterBoundaryPreview, ChapterBoundaryOutcome } from '../domain/chapterBoundary';
import type { ProjectState, JobSpec } from '../domain/types';
import type { Repository } from '../adapters/repository';
export interface ChapterBoundaryIntent {
  project_id:string; scene_id:string; structure_revision:number; document_json:string;
  preview:ChapterBoundaryPreview; operation_id:string; new_chapter_id:string;
  new_scene_id:string; empty_block_id:string; request:ChapterBoundaryRequest|null;
}
export function captureChapterIntent(state:ProjectState,sceneId:string,documentJson:string,blockId:string):ChapterBoundaryIntent {
  return {project_id:state.project.project_id,scene_id:sceneId,structure_revision:state.project.structure_revision,
    document_json:boundaryCanonical(JSON.parse(documentJson)),preview:previewChapterBoundary(state,sceneId,documentJson,blockId),
    operation_id:crypto.randomUUID(),new_chapter_id:crypto.randomUUID(),new_scene_id:crypto.randomUUID(),empty_block_id:crypto.randomUUID(),request:null};
}
export async function commitChapterIntent(repo:Repository,intent:ChapterBoundaryIntent,liveDocumentJson:string,guard:()=>void,job:JobSpec):Promise<ChapterBoundaryOutcome> {
  guard();
  if(boundaryCanonical(JSON.parse(liveDocumentJson))!==intent.document_json)throw new Error('The manuscript changed after this preview. Review the chapter boundary again.');
  if(!intent.request){
    const state=await repo.refreshState();guard();
    const scene=state.scenes.find(s=>!s.deleted&&s.scene_id===intent.scene_id);
    if(state.project.project_id!==intent.project_id||state.project.structure_revision!==intent.structure_revision||!scene?.head_json||scene.revision<1||boundaryCanonical(JSON.parse(scene.head_json))!==intent.document_json)
      throw new Error('The saved source or chapter structure changed. Review the boundary again.');
    intent.request={operation_id:intent.operation_id,scene_id:scene.scene_id,expected_revision:scene.revision,expected_structure_revision:intent.structure_revision,
      heading_block_id:intent.preview.heading_block_id,expected_title:intent.preview.title,new_chapter_id:intent.new_chapter_id,
      new_scene_id:intent.new_scene_id,empty_block_id:intent.empty_block_id,job};
  }
  guard();
  try{const result=await repo.startChapterAtHeading(intent.request);guard();return result;}
  catch(error){
    guard();
    // Read-only receipt discovery separates pre-commit storage failure from an
    // uncertain acknowledgment. A matching replay is validated by the repository.
    const found=await repo.listChapterOperations().catch(()=>[]);guard();
    if(!found.some(o=>o.operation_id===intent.operation_id))throw error;
    const result=await repo.startChapterAtHeading(intent.request);guard();return result;
  }
}
