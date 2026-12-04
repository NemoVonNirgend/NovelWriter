import contract from '../../shared/documentation-tools.json';
import {isRecord,parseChatResponse} from './chatResponse';
import type {ChatResponse} from './chatResponse';
import {parseWorkspaceReply} from './workspaceProvider';
import type {WorkspaceReply,WorkspaceRequest} from './workspaceProvider';
import type {WorkspaceContext} from '../domain/workspace';
import {exactKeys,utf16Boundary} from '../domain/sourceContracts';
import {ReferenceCitationError} from '../domain/referenceLibrary';
import type {WelcomeReadActivity} from './welcomeReferences';
export interface DocumentationCall {id:string;type:'function';function:{name:string;arguments:string}}
export type DocumentationMessage={role:'assistant';content:null;tool_calls:DocumentationCall[]}|{role:'tool';tool_call_id:string;content:string}|{role:'user';content:string};
export interface DocumentationToolProgress extends WelcomeReadActivity {notesSaved?:number;toolsSucceeded?:number;toolsFailed?:number}
const empty=()=>({schema_version:'workspace-2',reply:'',question:'',brief_proposals:[] as unknown[],findings:[],beats:[],links:[],documentation_updates:[] as unknown[]});
const text=(x:unknown,max:number)=>{if(typeof x!=='string'||!x.trim()||x.length>max||x.includes('\0'))throw new Error(`Use nonempty text of at most ${max} characters.`);return x;};
const stable=(x:unknown):string=>JSON.stringify(x,(_k,v)=>isRecord(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
function toolCalls(response:ChatResponse):DocumentationCall[]|null {
 if(response.status!==200){const p=parseChatResponse(response);throw new Error(p.kind==='error'?p.message:'The provider rejected this request.');}
 let raw:unknown;try{raw=JSON.parse(response.text);}catch{throw new Error('The provider returned an invalid response envelope.');}
 if(!isRecord(raw)||!Array.isArray(raw.choices)||raw.choices.length!==1||!isRecord(raw.choices[0]))throw new Error('The provider returned an invalid tool envelope.');
 const choice=raw.choices[0],message=choice.message;
 if(choice.finish_reason==='length')throw new Error('The model reached its provider output limit before finishing a tool call. Saved notes are kept.');
 if(!isRecord(message)||message.refusal)throw new Error('The provider declined this reference-reading request.');
 if(!Array.isArray(message.tool_calls)||!message.tool_calls.length)return null;
 if(!['tool_calls','stop'].includes(String(choice.finish_reason))||message.tool_calls.length>8)throw new Error('The provider returned incomplete or oversized tool calls.');
 return message.tool_calls.map((raw,i)=>{
  const call=isRecord(raw)?raw:{},fn=isRecord(call.function)?call.function:{};
  return {id:typeof call.id==='string'&&call.id.length<=200?call.id:`invalid-call-${i}`,type:'function',function:{name:typeof fn.name==='string'?fn.name.slice(0,100):'invalid_tool_call',arguments:typeof fn.arguments==='string'?fn.arguments:'null'}};
 });
}
/** Each genuine function call is checked in isolation and acknowledged only
 * after persistence. Invalid operations go back to the model as tool errors. */
export async function runDocumentationTools(input:{
 request:WorkspaceRequest;producer:string;log?:(kind:'tool_call'|'tool_result'|'run_complete',data:unknown)=>Promise<void>;
 respond:(context:WorkspaceContext,trace:DocumentationMessage[])=>Promise<ChatResponse>;
 commit:(reply:WorkspaceReply)=>Promise<{context:WorkspaceContext;noteId?:string}>;
 guard:()=>void;progress?:(update:DocumentationToolProgress)=>void;
}):Promise<WorkspaceReply>{
 let context=input.request.context,notesSaved=0,toolsSucceeded=0,toolsFailed=0,stalled=0;
 const recentErrors:string[]=[],failedCalls=new Map<string,string>();
 const trace:DocumentationMessage[]=[],cache=new Map<string,unknown>();
 const report=(phase:DocumentationToolProgress['phase'],message:string)=>input.progress?.({phase,message,notesSaved,toolsSucceeded,toolsFailed,recentErrors:[...recentErrors]});
 for(let round=0;round<32;round++){
  input.guard();report('waiting',round?'Waiting for the next notebook tool…':'Organizing the full story context with notebook tools…');
  const response=await input.respond(context,trace);input.guard();const rawCalls=toolCalls(response),calls=rawCalls?.map((call,i)=>({...call,id:`doc-${round}-${i}-${call.id}`.slice(0,200)}));
  if(!calls){trace.push({role:'user',content:contract.missing_tool_warning});toolsFailed++;if(++stalled>=4)throw new Error('The model repeatedly answered without using the notebook tools. Saved notes are kept; retry or choose another model.');report('correcting','The model did not use a tool. Asking it to correct its usage…');continue;}
  trace.push({role:'assistant',content:null,tool_calls:calls});let advanced=false;
  for(const call of calls){
   input.guard();await input.log?.('tool_call',{name:call.function.name,arguments:call.function.arguments,call_id:call.id});let result:unknown,prepared:WorkspaceReply|undefined,finish:{summary:string;issues:string[]}|undefined,key='';
   try{
    if(call.function.arguments.length>16000)throw new Error('Use a smaller tool call with at most 16,000 argument characters.');
    let args:unknown;try{args=JSON.parse(call.function.arguments);}catch{throw new Error('Arguments are not valid JSON. Escape quotes/newlines correctly and retry only this call.');}
    if(!isRecord(args))throw new Error('Tool arguments must be an object matching the supplied schema.');
    key=call.function.name+':'+stable(args);
    const cached=cache.get(key),currentCache=call.function.name==='find_reference_text'||isRecord(cached)&&cached.workspace_revision===context.workspace_revision;
    if(cache.has(key)&&currentCache){result=cached;}
    else if(call.function.name==='find_reference_text'){
     exactKeys(args,['reference_id','query']);const id=text(args.reference_id,200),query=text(args.query,500);
     const sections=context.documentation?.reference_sections?.filter(s=>s.id===id);if(!sections?.length)throw new Error('Use a supplied reference_id.');
     const matches:unknown[]=[];for(const s of sections){for(let at=s.text.indexOf(query);at>=0&&matches.length<8;at=s.text.indexOf(query,at+1)){let start=Math.max(0,at-150),end=Math.min(s.text.length,at+query.length+150);if(!utf16Boundary(s.text,start))start--;if(!utf16Boundary(s.text,end))end--;matches.push({reference_id:id,start_utf16:s.start_utf16+start,end_utf16:s.start_utf16+end,text:s.text.slice(start,end)});}}
     result={ok:true,matches,coverage:'Only the supplied original reference context was searched.'};report('tool',`Finding “${query}” in the source…`);
    }else if(call.function.name==='create_reference_note'||call.function.name==='update_reference_note'){
     const creating=call.function.name==='create_reference_note';
     if(creating&&('id' in args||'note_id' in args))throw new Error('Creating a new note takes no ID. Remove id/note_id entirely; the app generates the ID. Use update_reference_note only for an existing note_id.');
     exactKeys(args,creating?['kind','name','text','citations','reason']:['note_id','kind','name','text','citations','reason']);
     const target=creating?null:text(args.note_id,200);
     if(target&&!context.documentation?.record_ids.cards.includes(target))throw new Error('Unknown note_id. Use a supplied existing note ID, or create_reference_note with no ID for a new entry.');
     const existing=creating?context.documentation?.note_targets?.find(n=>n.kind===args.kind&&n.name===args.name):undefined;
     if(existing)throw new Error(`A note with this name and kind already exists. Use update_reference_note with note_id ${JSON.stringify(existing.id)}.`);
     if(!Array.isArray(args.citations)||!args.citations.length||args.citations.length>4)throw new Error('Supply 1–4 exact reference citations.');
     const citations=args.citations.map(c=>{if(!isRecord(c))throw new Error('Each citation needs reference_id and exact_quote.');exactKeys(c,['reference_id','exact_quote']);return {reference_id:c.reference_id,exact_quote:c.exact_quote,prefix:'',suffix:''};});
     const raw=empty();raw.documentation_updates=[{kind:'card',id:target,record_kind:args.kind,name:args.name,text:args.text,certainty:'tentative',reference_ids:[...new Set(citations.map(c=>c.reference_id))],reference_citations:citations,reason:args.reason}];
     prepared=parseWorkspaceReply({status:200,headers:{},text:JSON.stringify(raw)},{...input.request,context},input.producer);report('saving',`Saving ${text(args.name,500)}…`);
    }else if(call.function.name==='set_story_brief'){
     exactKeys(args,['field','text','reason']);const raw=empty();raw.brief_proposals=[{field:args.field,text:args.text,reason:args.reason,status:'tentative'}];
     prepared=parseWorkspaceReply({status:200,headers:{},text:JSON.stringify(raw)},{...input.request,context},input.producer);report('saving',`Saving the ${text(args.field,50)}…`);
    }else if(call.function.name==='record_open_question'){
     exactKeys(args,['title','question','notes','importance','reason']);const title=text(args.title,500),question=text(args.question,12000);
     const existing=context.documentation?.thread_titles?.find(t=>t.category==='open_question'&&t.title===title);
     const raw=empty();raw.documentation_updates=[{kind:'thread',category:'open_question',id:existing?.id??null,title,question,notes:args.notes,importance:args.importance,status:existing?.status??'open',reason:args.reason}];
     prepared=parseWorkspaceReply({status:200,headers:{},text:JSON.stringify(raw)},{...input.request,context},input.producer);report('saving',`Saving open question: ${title}…`);
    }else if(call.function.name==='finish_reference_intake'){
     if(calls.length!==1)throw new Error('Call finish_reference_intake by itself after checking all other tool results.');
     exactKeys(args,['summary','unresolved_tool_call_ids']);if(!Array.isArray(args.unresolved_tool_call_ids)||args.unresolved_tool_call_ids.length>8)throw new Error('Use unresolved_tool_call_ids: [] when all saves succeeded. Open story details are not processing failures.');
     const ids=args.unresolved_tool_call_ids.map(x=>text(x,200));
     if(ids.some(id=>!failedCalls.has(id)))throw new Error('Only actual failed tool_call_id values may be unresolved. OPEN story names, plot questions and absent manuscript prose are normal; keep them in notes and return [] when tools succeeded.');
     finish={summary:text(args.summary,2000),issues:ids.map(id=>failedCalls.get(id)!)};result={ok:true,finished:true};
    }else throw new Error('Unknown tool. Use one of the supplied notebook tools; no action was performed.');
   }catch(error){
    toolsFailed++;const message=error instanceof ReferenceCitationError?`The exact quote ${JSON.stringify(error.quote.slice(0,160))} in reference ${JSON.stringify(error.referenceId)} is ${error.problem==='missing'?'absent from the supplied source':'ambiguous'}. Use find_reference_text to locate a real unique quotation, then retry this note.`:error instanceof Error?error.message:'Invalid tool arguments.';
    failedCalls.set(call.id,message);recentErrors.push(`${call.function.name}: ${message}`);if(recentErrors.length>8)recentErrors.shift();
    result={ok:false,error:message,warning:toolsFailed>=2?'Repeated tool failures: this usage is not working. Recheck the tool schema and the original source, adjust the arguments, and retry only the failed operation. Saved notes are kept.':undefined};report('correcting',`${call.function.name} needs correction. Saved notes are kept.`);
   }
   if(prepared){
    // Persistence/source errors are fatal; asking the model to fix local I/O
    // would repeat writes. Validation errors above are recoverable tool results.
    const before=context.workspace_revision,committed=await input.commit(prepared);input.guard();context=committed.context;
    const changed=context.workspace_revision!==before;notesSaved+=changed?1:0;toolsSucceeded++;advanced ||= changed;result={ok:true,saved:true,changed,note_id:committed.noteId??null,workspace_revision:context.workspace_revision};report('tool',changed?`Saved ${notesSaved} notebook ${notesSaved===1?'update':'updates'}.`:'This note was already saved.');
   }else if(isRecord(result)&&result.ok&&!cache.has(key)&&!finish){toolsSucceeded++;advanced=true;}
   if(isRecord(result)&&result.ok&&!finish)cache.set(key,result);
   await input.log?.('tool_result',{name:call.function.name,call_id:call.id,result});
   trace.push({role:'tool',tool_call_id:call.id,content:JSON.stringify(result)});
   if(finish){
    if(finish.issues.length)throw new Error(`Notes saved, with unresolved issues: ${finish.issues.join(' ')} Retry to continue organizing, or start chat with the saved notes.`);
    if(!notesSaved&&!context.documentation?.record_ids.cards.length&&!context.documentation?.record_ids.threads.length)throw new Error('The model finished without saving any story notes. Retry or continue without reading.');
    await input.log?.('run_complete',{notesSaved,toolsSucceeded,toolsFailed});
    report('tool',notesSaved?`Finished organizing ${notesSaved} saved notes.`:'Reference organization complete. Previously saved notes are kept.');
    return parseWorkspaceReply({status:200,headers:{},text:JSON.stringify(empty())},{...input.request,context},input.producer);
   }
  }
  stalled=advanced?0:stalled+1;
  if(stalled>=4)throw new Error('The model repeated failing or cached tools without making progress. Saved notes are kept; retry to continue.');
 }
 throw new Error('The notebook tool run reached its step limit. Saved notes are kept; retry to continue organizing.');
}
