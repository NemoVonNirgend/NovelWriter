import type { Editor } from '@tiptap/react';
import { Fragment } from '@tiptap/pm/model';
import { closeHistory } from '@tiptap/pm/history';
import type { Scene } from '../domain/types';
import type { MechanicsRun } from '../domain/writingTools';
import { parseDoc } from '../domain/editorProjection';
import { sliceInline, reviseInline } from '../domain/paragraphRevision';
function canonical(v:unknown):string {const sort=(x:unknown):unknown=>Array.isArray(x)?x.map(sort):x&&typeof x==='object'?Object.fromEntries(Object.entries(x).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,sort(v)])):x;return JSON.stringify(sort(v));}
/** Apply exact, nonoverlapping proposals as ONE undoable editor transaction.
 * Any unsaved editor change invalidates the batch conservatively. */
export function applyMechanics(editor:Editor,scene:Scene,run:MechanicsRun,ids:string[]):void{
  if(editor.isDestroyed||!editor.isEditable||editor.view.composing)throw new Error('Finish the active edit or composition first.');
  if(scene.scene_id!==run.scene_id||scene.revision!==run.revision||scene.content_hash!==run.content_hash||!scene.head_json||canonical(editor.getJSON())!==canonical(JSON.parse(scene.head_json)))throw new Error('The draft changed after this review. Save and review again before applying.');
  const wanted=new Set(ids),issues=run.issues.filter(i=>wanted.has(i.id)&&i.status==='pending');
  if(!issues.length||issues.length!==wanted.size)throw new Error('Select current, pending proposals only.');
  const doc=parseDoc(scene.head_json)!;const plans=issues.map(i=>{
    const a=i.source;let offset=0,from=-1,to=-1;let content:ReturnType<typeof reviseInline>=[];
    for(const block of doc.content??[]){let size=0;for(const node of block.content??[])size+=node.type==='hardBreak'?1:(node.text?.length??0);
      if(block.attrs?.id===a.start_block_id){const text=(block.content??[]).map(n=>n.type==='hardBreak'?'\n':n.text??'').join('');
        if(a.start_block_id!==a.end_block_id||text.slice(a.start_utf16,a.end_utf16)!==a.exact_quote||!text.slice(0,a.start_utf16).endsWith(a.prefix)||!text.slice(a.end_utf16).startsWith(a.suffix))throw new Error('The proposed source no longer matches.');
        from=offset+1+a.start_utf16;to=offset+1+a.end_utf16;content=reviseInline(sliceInline(block.content??[],a.start_utf16,a.end_utf16),i.replacement);break;
      }offset+=size+2;
    }if(from<0)throw new Error('The reviewed paragraph no longer exists.');return {from,to,content};
  }).sort((a,b)=>b.from-a.from);
  for(let n=1;n<plans.length;n++)if(plans[n].to>plans[n-1].from)throw new Error('Selected corrections overlap. Apply one and review again.');
  let tr=closeHistory(editor.state.tr);
  for(const p of plans)tr=tr.replaceWith(p.from,p.to,Fragment.fromArray(p.content.map(n=>editor.state.schema.nodeFromJSON(n))));
  tr.setMeta('mechanicsAcceptance',{run:run.id,issues:[...wanted]});editor.view.dispatch(tr.scrollIntoView());editor.view.dispatch(closeHistory(editor.state.tr).setMeta('addToHistory',false));
}
