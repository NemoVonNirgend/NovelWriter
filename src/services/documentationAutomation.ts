import type { MaintenanceClaim } from '../domain/maintenance';
import { activeReferences, libraryFor } from '../domain/referenceLibrary';
import { referenceSlices,referenceSliceKey } from '../domain/documentation';
import type { ReferenceSlice } from '../domain/documentation';
import type { ProjectState } from '../domain/types';
import type { AuthorWorkspace } from '../domain/workspace';
export interface DocumentationScope{maintenance?:MaintenanceClaim;instruction?:string;key:string;sceneIds:string[];referenceScope?:ReferenceSlice[]}
/** Notebook output never participates in this key: no self-triggering loop. */
export function documentationScopes(state:ProjectState,w:AuthorWorkspace):DocumentationScope[]{
 const done=new Set(w.documentation.completed_sources),scopes:DocumentationScope[]=[];
 for(const reference of activeReferences(w))for(const slice of referenceSlices(reference)){
  const key=referenceSliceKey(slice);if(!done.has(key))scopes.push({key,sceneIds:[],referenceScope:[slice]});
 }
 for(const scene of state.scenes.filter(s=>!s.deleted&&s.revision>0&&s.content_hash&&s.plain_text?.trim())){
  // Extraction must finish before higher-level maintenance consumes its notes.
  if(!state.summaries.some(s=>s.scene_id===scene.scene_id&&!s.stale&&s.input_revision===scene.revision))continue;
  const key=`scene:${scene.scene_id}:${scene.revision}:${scene.content_hash}:library:${libraryFor(w.documentation.references,w.documentation.library).epoch}`;
  if(!done.has(key))scopes.push({key,sceneIds:[scene.scene_id]});
 }
 return scopes;
}

/** Keep only still-relevant completion keys. Never silently evict a current key
 * and then bill for the same input forever when an exceptionally large project
 * exceeds the bounded index. The worker surfaces the capacity error. */
export function recordDocumentationCompletion(w:AuthorWorkspace,state:ProjectState,key:string):void{
 const current=new Set<string>();
 for(const r of activeReferences(w))for(const section of referenceSlices(r))current.add(referenceSliceKey(section));
 for(const s of state.scenes)if(!s.deleted&&s.revision>0&&s.content_hash)current.add(`scene:${s.scene_id}:${s.revision}:${s.content_hash}:library:${libraryFor(w.documentation.references,w.documentation.library).epoch}`);
 const retained=[...new Set(w.documentation.completed_sources.filter(k=>current.has(k)))];
 if(!current.has(key))throw new Error('Documentation source changed; its completion was not recorded.');
 if(!retained.includes(key))retained.push(key);
 if(retained.length>2000)throw new Error('The automatic notebook completion index is full. No current input was silently forgotten or resubmitted.');
 w.documentation.completed_sources=retained;
}
