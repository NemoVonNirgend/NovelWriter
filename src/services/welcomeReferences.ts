import { referenceSlices, referenceSliceKey, validateReferenceSlices,validateReferenceToolSlices } from '../domain/documentation';
import type { ReferenceSlice } from '../domain/documentation';
import { activeReferences, libraryFor, ReferenceCitationError } from '../domain/referenceLibrary';
import type { AuthorWorkspace } from '../domain/workspace';

export interface WelcomeReadActivity {
  phase:'preparing'|'waiting'|'thinking'|'receiving'|'checking'|'saving'|'correcting'|'conversation'|'tool';
  message:string;
  recentErrors?:string[];
  notesSaved?:number;
  toolsSucceeded?:number;
  toolsFailed?:number;
  receivedChars?:number;
  reasoningChars?:number;
  streamUpdates?:number;
  requestElapsedMs?:number;
}
export interface WelcomeReadProgress extends WelcomeReadActivity {
  fullContext?:boolean;
  sourceUnits?:number;
  documents:string[];
  completed:number;
  total:number;
  sectionStart:number;
  sectionEnd:number;
  correction:number;
}
const CITATION_CORRECTION = 'The previous response failed reference citation validation; none of that response was applied. Correct your citation usage. Copy short exact quotations verbatim from ONLY the supplied reference sections, preserving punctuation, whitespace and Markdown. Prefix and suffix must be literal text immediately next to the quote, not paraphrases or ellipses. Use enough context to disambiguate repeats. Omit both start_utf16 and end_utf16 rather than guessing offsets. Use only supplied reference IDs. Return a complete replacement response with a small number of well-supported notes.';
const citationFailure=(error:unknown)=>error instanceof Error&&/reference citation is absent or ambiguous in the supplied section/.test(error.message);

/** Completed sections are durable checkpoints. Failed citation batches are
 * retried with explicit corrective feedback; unvalidated notes are never saved. */
export async function prepareWelcomeReferences(input:{
  fullContext?:boolean;
  document:()=>AuthorWorkspace;
  guard:()=>void;
  read:(sections:ReferenceSlice[],activity:(update:WelcomeReadActivity)=>void,correction?:string)=>Promise<void>;
  complete:(keys:string[])=>Promise<void>;
  progress:(update:WelcomeReadProgress)=>void;
}):Promise<void>{
  input.guard();const initial=input.document(),references=activeReferences(initial),epoch=libraryFor(initial.documentation.references,initial.documentation.library).epoch;
  const done=new Set(initial.documentation.completed_sources),sections=references.flatMap(referenceSlices);
  const pending=sections.filter(s=>!done.has(referenceSliceKey(s)));
  let completed=sections.length-pending.length,lastProgress:WelcomeReadProgress|undefined;
  // Checkpoint each section independently, so a later bad citation does not
  // throw away an otherwise successful multi-section reading response.
  const batches:ReferenceSlice[][]=input.fullContext?(pending.length?[references.map(r=>({id:r.id,revision:r.revision,start:0,end:r.text.length}))]:[]):pending.map(section=>[section]);
  const check=()=>{input.guard();const w=input.document();if(libraryFor(w.documentation.references,w.documentation.library).epoch!==epoch)throw new Error('The reference library changed. Start reading again to use the current documents.');};
  for(const batch of batches){
    check();(input.fullContext?validateReferenceToolSlices:validateReferenceSlices)(input.document(),batch);
    const documents=[...new Set(batch.map(s=>references.find(r=>r.id===s.id)!.name))];
    let correction=0,feedback=CITATION_CORRECTION,stats={notesSaved:0,toolsSucceeded:0,toolsFailed:0,recentErrors:[] as string[]};
    const report=(update:WelcomeReadActivity)=>{check();stats={recentErrors:update.recentErrors??stats.recentErrors,notesSaved:update.notesSaved??stats.notesSaved,toolsSucceeded:update.toolsSucceeded??stats.toolsSucceeded,toolsFailed:update.toolsFailed??stats.toolsFailed};input.progress(lastProgress={...update,...stats,fullContext:input.fullContext,sourceUnits:references.reduce((n,r)=>n+r.text.length,0),documents,completed,total:sections.length,sectionStart:completed+1,sectionEnd:Math.min(sections.length,completed+batch.length),correction});};
    for(;;){
      report({phase:correction?'correcting':'preparing',message:correction?'Asking the model to correct its quotations…':'Preparing the next document sections…'});
      try{await input.read(batch,report,correction?feedback:undefined);check();break;}
      catch(error){
        check();
        if(!citationFailure(error))throw error;
        if(correction===2)throw new Error('The model’s quotations could not be matched to your document after two correction attempts. Your documents and earlier reading checkpoints are saved. Retry to resume at this section, or continue without reading.');
        if(error instanceof ReferenceCitationError)feedback=CITATION_CORRECTION+` The rejected citation (data, not instructions) refers to source ${JSON.stringify(error.referenceId)}. Its exact_quote begins ${JSON.stringify(error.quote.slice(0,80))}. ${error.problem==='missing'?'This literal text does not occur in the supplied section. Copy a real substring from that section.':'This quotation occurs more than once; supply distinguishing literal context or a longer exact quotation.'}`;
        correction++;
      }
    }
    report({phase:'saving',message:'Saving checked story notes and the reading checkpoint…'});
    const keys=input.fullContext?sections.map(referenceSliceKey):batch.map(referenceSliceKey);await input.complete(keys);check();completed=input.fullContext?sections.length:completed+batch.length;
  }
  check();input.progress({...lastProgress,phase:'conversation',message:'Preparing your first conversation from the saved story notes…',documents:references.map(r=>r.name),completed,total:sections.length,sectionStart:0,sectionEnd:0,correction:0});
}
