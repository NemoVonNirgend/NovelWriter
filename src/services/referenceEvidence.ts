import type { AuthorWorkspace, WorkspaceContext } from '../domain/workspace';
import { referenceContext, validateReferenceSlices,validateReferenceToolSlices } from '../domain/documentation';
import { activeReferences, libraryFor } from '../domain/referenceLibrary';
import { sourceTextHash } from '../domain/sourceContracts';
export async function captureReferenceEvidence(w:AuthorWorkspace,ctx:WorkspaceContext):Promise<void>{
  if(!ctx.documentation)throw new Error('Missing source context');
  const refs=activeReferences(w);
  if(ctx.reference_scope)(ctx.reference_tool_mode?validateReferenceToolSlices:validateReferenceSlices)(w,ctx.reference_scope);
  const scopes=ctx.reference_scope??referenceContext(w).map(r=>({id:r.id,revision:r.revision,start:0,end:r.text.length}));
  ctx.documentation.reference_sections=await Promise.all(scopes.map(async s=>{
    const r=refs.find(r=>r.id===s.id&&r.revision===s.revision);if(!r)throw new Error('Reference changed');
    return {id:r.id,revision:r.revision,content_hash:r.content_hash??await sourceTextHash(r.text),start_utf16:s.start,end_utf16:s.end,text:r.text.slice(s.start,s.end)};
  }));
  ctx.documentation.reference_ids=[...new Set(scopes.map(s=>s.id))];
  ctx.documentation.reference_epoch=libraryFor(w.documentation.references,w.documentation.library).epoch;
}
