/** Bounded search/read/answer coordinator. The provider only proposes follow-up
 * queries, reads of supplied candidates, or an answer. No editor is reachable. */
import type { Repository } from '../adapters/repository';
import { chapterCatalogue, chapterToolKey } from '../domain/chapterTools';
import type { ChapterToolRequest, ChapterToolResult } from '../domain/chapterTools';
import { retrievalBoundary } from '../domain/sourceRetrieval';
import { chatContext, DEFAULT_CHAT_OPTIONS } from '../domain/chatContext';
import type { ChatOptions } from '../domain/chatContext';
import { modelToolCalls } from './modelTools';
import type { ModelTool, WebSearchResult, WebSource } from './modelTools';
import type { ProjectState } from '../domain/types';
import type { WorkspaceContext } from '../domain/workspace';
import { captureWorkspaceContext } from '../domain/workspace';
import { libraryFor } from '../domain/referenceLibrary';
import { quoteRetrievedSegment } from '../domain/sourceRetrieval';
import type { SourcePassage, SearchCoverage } from '../domain/sourceRetrieval';
import { exactKeys, utf16Boundary } from '../domain/sourceContracts';
import {
  CONVERSATION_LIMITS as LIMITS, conversationIntent, conversationSegments, readingCoverage,
  captureConversationBoundary, requireConversationBoundary, boundedQuery, conversationText,
} from '../domain/conversation';
import type { ConversationBoundary, ConversationEvidence, ConversationIntent, ConversationSelection, ConversationRoundInput, ConversationSegment, ConversationCitation, ReferenceActionSuggestion } from '../domain/conversation';
import { searchBook, readBookPassages } from './bookRetrieval';
import type { BookSearchResult } from './bookRetrieval';
import { parseChatResponse, isRecord } from './chatResponse';
import type { ChatResponse } from './chatResponse';
import { parseWorkspaceReply } from './workspaceProvider';
import type { WorkspaceReply } from './workspaceProvider';

export interface ConversationRound { input:ConversationRoundInput; segments:ConversationSegment[]; context:WorkspaceContext; signal:AbortSignal; chapterCatalogue?:unknown; toolResults?:ChapterToolResult[]; chatContext?:ReturnType<typeof chatContext>; webResults?:WebSearchResult[] }
export interface ConversationProvider { label:string; respond(round:ConversationRound):Promise<ChatResponse> }
export interface ConversationOptions {
  chatOptions?:ChatOptions; webSearch?:(query:string,boundary:ConversationBoundary,signal:AbortSignal)=>Promise<WebSearchResult>;
  repo:Repository; provider:ConversationProvider; authorMessageId:string; signal:AbortSignal;
  focusSceneId?:string|null; selection?:ConversationSelection|null; historicalReferenceIds?:string[];
  /** Sync/async author permission + originating project-open identity check. */
  guard:()=>void|Promise<void>; progress?:(message:string)=>void;
}
export interface ConversationResult { reply:WorkspaceReply; evidence:ConversationEvidence; boundary:ConversationBoundary;webSources?:WebSource[] }
type Parsed = {kind:'tools';calls:ModelTool[]}|{kind:'search';query:string}|{kind:'read';candidateIds:string[]}|{kind:'answer';reply:WorkspaceReply;citations:ConversationCitation[];outcome:ConversationEvidence['outcome'];referenceAction:ReferenceActionSuggestion|null;webSources:WebSource[]};
const fail=(s:string):never=>{throw new Error(`Conversation: ${s}`);};
const rawObject=(x:unknown):Record<string,unknown>=>isRecord(x)?x:fail('expected an object');
const array=(x:unknown,n:number):unknown[]=>Array.isArray(x)&&x.length<=n?x:fail('invalid or oversized list');
function abortable<T>(work:Promise<T>,signal:AbortSignal):Promise<T>{
  return new Promise<T>((resolve,reject)=>{
    const abort=()=>{signal.removeEventListener('abort',abort);reject(new Error('Conversation: request cancelled'));};
    // Attach handlers even when already cancelled so late rejection is observed.
    work.then(value=>{signal.removeEventListener('abort',abort);if(signal.aborted)abort();else resolve(value);},error=>{signal.removeEventListener('abort',abort);reject(error);});
    if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
  });
}
const emptyNotebook=()=>({schema_version:'workspace-2',reply:'',question:'',brief_proposals:[],findings:[],beats:[],links:[],documentation_updates:[]});

export function conversationWorkspaceContext(s:ProjectState,passages:SourcePassage[],authorId:string):WorkspaceContext {
  const ctx=captureWorkspaceContext(s,s.workspace?.revision??0,[]),segments=conversationSegments(passages);
  ctx.retrieved_segments=segments;ctx.complete_scene_ids=[...new Set(passages.filter(p=>p.kind==='manuscript'&&p.complete_source).map(p=>p.source_id))];
  const sceneMap=new Map<string,WorkspaceContext['sources'][number]>();
  for(const segment of segments){const source=segment.source;if(source.kind!=='manuscript')continue;const a=source.anchor;
    const row=sceneMap.get(a.scene_id)??{scene_id:a.scene_id,title:s.scenes.find(x=>x.scene_id===a.scene_id)?.title??'',revision:a.scene_revision,content_hash:a.source_content_hash,blocks:[]};
    // These are supplied fragments, not reconstructed full blocks. The source
    // validator below uses immutable segment locators, never fragment offsets.
    row.blocks.push({id:a.start_block_id,text:segment.text});sceneMap.set(a.scene_id,row);
  }
  ctx.sources=[...sceneMap.values()];
  const d=ctx.documentation!,w=s.workspace!.document;
  d.author_message=structuredClone(w.messages.find(m=>m.id===authorId&&m.role==='author'&&!m.removed)??null);d.author_message_id=authorId;
  d.reference_sections=segments.flatMap(segment=>{const x=segment.source;return x.kind==='reference'&&x.precision==='passage'?[{id:x.reference_id,revision:x.revision,content_hash:x.content_hash,start_utf16:x.span.start_utf16,end_utf16:x.span.end_utf16,text:segment.text}]:[];});
  d.reference_ids=[...new Set(d.reference_sections.map(x=>x.id))];d.reference_versions=d.reference_ids.map(id=>{const r=w.documentation.references.find(r=>r.id===id)!;return {id,revision:r.revision};});
  return ctx;
}
function citation(raw:unknown,round:ConversationRound,index:number):ConversationCitation {
  const q=rawObject(raw);exactKeys(q,['segment_id','exact_quote','claim']);
  const segment=round.segments.find(s=>s.segment_id===q.segment_id);if(!segment)return fail('a citation names an unread passage');
  const quote=conversationText(q.exact_quote,2000),claim=conversationText(q.claim,1000);
  const start=segment.text.indexOf(quote),end=start+quote.length;
  if(!quote.trim()||!claim.trim()||start<0||!utf16Boundary(segment.text,start)||!utf16Boundary(segment.text,end))return fail('citation does not match an exact supplied quotation');
  if(segment.text.indexOf(quote,start+1)>=0)return fail('citation is ambiguous in the supplied passage; return a longer exact quote that identifies one occurrence');
  return {label:`Source ${index+1}`,claim,source:quoteRetrievedSegment(segment,start,end)};
}
export function parseConversationReply(response:ChatResponse,round:ConversationRound,producer:string,state:ProjectState):Parsed {
  const calls=modelToolCalls(response);if(calls)return {kind:'tools',calls};
  const parsed=parseChatResponse(response,180000);if(parsed.kind!=='proposal')return fail(parsed.kind==='declined'?parsed.reason:parsed.message);
  const r=parsed.proposal;if(r.schema_version!=='conversation-1')return fail('unsupported conversation response version');
  if(r.action==='search'){
    exactKeys(r,['schema_version','action','query']);const query=conversationText(r.query,1500).trim();if(!query)return fail('empty search query');return {kind:'search',query};
  }
  if(r.action==='read'){
    exactKeys(r,['schema_version','action','candidate_ids']);const candidateIds=array(r.candidate_ids,4).map(x=>conversationText(x,2000));
    if(!candidateIds.length||new Set(candidateIds).size!==candidateIds.length||candidateIds.some(id=>!round.input.candidates.some(c=>c.key===id)))return fail('read request must use current supplied candidate IDs');
    return {kind:'read',candidateIds};
  }
  exactKeys(r,['schema_version','action','status','reply','question','citations','notebook','reference_action','web_citations']);if(r.action!=='answer')return fail('unsupported operation');
  if(!['supported','limited','discussion'].includes(String(r.status)))return fail('invalid answer status');
  const answer=conversationText(r.reply,9000),question=conversationText(r.question??'',2000);
  const citations=array(r.citations??[],24).map((c,i)=>citation(c,round,i));
  for(const c of citations)if(!answer.includes(c.claim))return fail('citation claim must occur literally in the answer');
  if(r.status==='supported'&&!citations.length)return fail('supported answer has no supplied evidence');
  const notebook=r.notebook===undefined?emptyNotebook():rawObject(r.notebook);
  // The model cannot smuggle an additional, uncited answer through notebook text.
  if(notebook.reply!==''||notebook.question!=='')return fail('notebook reply/question must be empty');
  const reply=parseWorkspaceReply({status:200,headers:{},text:JSON.stringify(notebook)}, {mode:round.input.intent==='onboarding'?'onboarding':'conversation',instruction:state.workspace!.document.messages.find(m=>m.id===round.input.author_message_id)!.text,context:round.context,signal:round.signal},producer);
  reply.reply=answer;reply.question=question;
  let referenceAction:ReferenceActionSuggestion|null=null;
  if(r.reference_action!==undefined&&r.reference_action!==null){const a=rawObject(r.reference_action);exactKeys(a,['kind','document_id','reason']);
    if(!['replace','exclude','enable','purge'].includes(String(a.kind)))return fail('unsupported source action');const documentId=conversationText(a.document_id,200);
    if(!libraryFor(state.workspace!.document.documentation.references,state.workspace!.document.documentation.library).documents.some(d=>d.id===documentId&&d.state!=='purged'))return fail('unknown source action target');
    referenceAction={kind:a.kind as ReferenceActionSuggestion['kind'],document_id:documentId,reason:conversationText(a.reason,2000)};
  }
  const webSources:WebSource[]=[];
  for(const raw of array(r.web_citations??[],20)){const c=rawObject(raw);exactKeys(c,['url','claim']);const url=conversationText(c.url,2000),claim=conversationText(c.claim,1000);const source=round.webResults?.flatMap(r=>r.sources).find(s=>s.url===url);if(!source||!answer.includes(url)||!answer.includes(claim))fail('web citation is absent from actual research results or the answer');webSources.push(source!);}
  return {kind:'answer',reply,citations,outcome:r.status as ConversationEvidence['outcome'],referenceAction,webSources};
}

export async function runConversation(options:ConversationOptions):Promise<ConversationResult>{
  const handle=options.repo.forSession(),requestId=crypto.randomUUID(),signal=options.signal;
  const safe=async()=>{if(signal.aborted)fail('request cancelled');await options.guard();if(signal.aborted)fail('request cancelled');};
  await safe();let initial=await handle.refreshState();await safe();
  const boundary=await captureConversationBoundary(initial,options.authorMessageId);await safe();
  const author=initial.workspace!.document.messages.find(m=>m.id===options.authorMessageId&&m.role==='author'&&!m.removed)!;
  const selection=options.selection??null;if(selection){conversationText(selection.text,LIMITS.selectionUnits);conversationText(selection.label,500);if(!selection.text.trim())fail('empty selected passage');}
  const intent:ConversationIntent=conversationIntent(author.text,initial.workspace!.document.onboarding_complete,selection);
  const history=options.historicalReferenceIds??[];if(history.length>12||new Set(history).size!==history.length)fail('invalid historical selection');
  const check=async()=>{await safe();const state=await handle.refreshState();await safe();await requireConversationBoundary(state,boundary);await safe();return state;};
  let search:BookSearchResult|null=null;const queries:string[]=[],coverages:SearchCoverage[]=[],passages:SourcePassage[]=[],notices:string[]=[],chapterRequests:ChapterToolRequest[]=[],chapterResults:ChapterToolResult[]=[],webResults:WebSearchResult[]=[];
  const searchCache=new Map<string,BookSearchResult>(),webAttempts=new Map<string,string|undefined>(),toolFeedback:string[]=[],toolFailures=new Map<string,number>();
  let forceAnswer=false,stalledRounds=0,transmitted=0,omitted=0,rounds=0;
  const preview=(s:string)=>{const end=Math.min(s.length,1000);return s.slice(0,utf16Boundary(s,end)?end:end-1);};
  const notice=(s:string,priority=false)=>{const short=preview(s);if(!notices.includes(short)){if(notices.length<30)notices.push(short);else if(priority)notices[29]=short;}};
  const feedback=(s:string,priority=false)=>{toolFeedback.push(preview(s));notice(s,priority);};
  const toolAdvice=(name:string)=>name==='read_chapter'?'Check chapter_id against chapter_catalogue, start against the chapter bounds, and max_units (1–24000). Page using next; try grep for a narrower passage.':name==='grep_chapter'?'Check chapter_id (or null for all chapters), pattern, case_sensitive, regex and cursor. Rust regex excludes lookaround and backreferences.':name==='web_search'?'Supply the required nonempty search_query. A service, authentication or rate-limit failure may require a different tool or an honest limitation, rather than another query.':'Choose a supplied function tool and follow its required argument schema.';
  const toolFailed=(name:string,error:string)=>{
    const failures=(toolFailures.get(name)??0)+1;toolFailures.set(name,failures);
    feedback(`${name} failed (${failures} consecutive failed uses): ${error} ${toolAdvice(name)}`);
    if(failures>=2)feedback(`TOOL USAGE WARNING: Your ${name} calls are not working correctly (${failures} consecutive failures). Inspect the diagnostic above and adjust your usage before calling again: correct the arguments or choose a different tool/strategy. Do not repeat the unchanged failing call. Do not claim it succeeded. Other tools remain available.`,true);
  };
  const toolSucceeded=(name:string)=>{if(toolFailures.delete(name))feedback(`${name} now has a valid result; its earlier failure warning is cleared. Continue the tool chain normally.`);};
  notice('Only the opened original passages can support citations. Search results and summaries are navigation hints; a search miss does not prove absence.');
  if(selection)notice('Only the explicitly selected live passage is included as unsaved text. It is not saved-source citation evidence; the rest of the live draft is not sent.');
  if(intent==='proposed_edit')notice('Chat suggestions do not change prose. Use Refine selection to compare and explicitly accept an edit.');
  const find=async(query:string)=>{
    await check();options.progress?.('Searching saved book and reference passages…');
    const cached=searchCache.get(query);if(cached){search=cached;feedback(`Search already completed: ${query}. Cached candidates are available; use unread candidates or continue with another query/tool.`);return true;}
    if(queries.length>=LIMITS.searches){feedback('The indexed-search query limit was reached. Existing candidates, chapter tools and other available tools may still be used.');return false;}
    // A benign notebook save can retire P03's conservative read boundary. Retry
    // local preparation once only after the substantive conversation fence holds.
    for(let attempt=0;;attempt++){try{search=await searchBook(handle,{query,focus_scene_id:options.focusSceneId,historical_reference_ids:history},signal);break;}
      catch(e){await check();if(attempt||!/context changed/i.test(String(e)))throw e;}}
    await check();queries.push(query);searchCache.set(query,search!);coverages.push(search!.coverage);search!.notices.forEach(s=>notice(s));return true;
  };
  const read=async(ids:string[])=>{
    if(!search)return;await check();const remaining=12-passages.filter(p=>!p.candidate_id.startsWith('chapter-')).length;
    const selected=ids.filter(id=>!passages.some(p=>p.candidate_id===id)).slice(0,Math.min(remaining,LIMITS.newPackages));
    if(!selected.length)return;
    options.progress?.('Reading original passages and checking their versions…');
    let readResult;try{readResult=await readBookPassages(handle,search,selected,signal);}
    catch(e){await check();if(!/context changed/i.test(String(e)))throw e;
      // Same source versions; only generated metadata changed. Re-search creates
      // fresh private read authority rather than cloning an old search object.
      search=await searchBook(handle,{query:search.query,focus_scene_id:options.focusSceneId,historical_reference_ids:history},signal);
      searchCache.set(search.query,search);
      if(selected.some(id=>!search!.candidates.some(c=>c.key===id)))throw e;readResult=await readBookPassages(handle,search,selected,signal);}
    await check();omitted+=readResult.coverage.omitted.length;
    for(const p of readResult.passages){const next=[...passages,p],size=conversationSegments(next).reduce((n,s)=>n+s.text.length,0);
      if(size>LIMITS.sourceUnits||transmitted+size>LIMITS.transmittedUnits){omitted++;notice('Some passages were not opened for the answer because the cumulative reading/transmission budget was reached.');continue;}passages.push(p);}
  };
  const query=boundedQuery(author.text);if(query!==author.text)notice('The initial local search uses the first 1,500 UTF-16 units of your message; the full author message remains in the conversation.');
  // Onboarding without saved sources does not manufacture evidence or require
  // the author to fill out a form. It can still organize uploaded references.
  const hasSources=initial.scenes.some(s=>!s.deleted&&s.revision>0)||initial.workspace!.document.documentation.references.length>0;
  if(hasSources&&/[\p{L}\p{N}]/u.test(query)){
    try{if(await find(query))await read(search!.candidates.slice(0,4).map(c=>c.key));}
    catch(e){if(/enter a question or choose a source/.test(String(e)))notice('No searchable terms were found in this message.');else throw e;}
  }
  let last:ConversationRound|null=null;
  const finish=async(reply:WorkspaceReply,citations:ConversationCitation[],outcome:ConversationEvidence['outcome'],referenceAction:ReferenceActionSuggestion|null,webSources:WebSource[]=[]):Promise<ConversationResult>=>{
    await check();return {reply,boundary,webSources,evidence:{schema_version:1,request_id:requestId,intent,boundary,queries,outcome,citations,coverage:readingCoverage(passages,coverages,rounds,transmitted,omitted),notices,selected_live_excerpt:!!selection,reference_action:referenceAction}};
  };
  for(let index=0;index<LIMITS.rounds;index++){
    passages.sort((a,b)=>Number(a.candidate_id.startsWith('chapter-'))-Number(b.candidate_id.startsWith('chapter-')));
    initial=await check();const segments=conversationSegments(passages),units=segments.reduce((n,s)=>n+s.text.length,0);
    const progressBefore=queries.length+chapterRequests.length+webAttempts.size+units;
    if(transmitted+units>LIMITS.transmittedUnits)break;
    const allowFollowup=!forceAnswer&&index<LIMITS.rounds-1&&passages.length<LIMITS.packages&&transmitted+units*2<LIMITS.transmittedUnits;
    const input:ConversationRoundInput={request_id:requestId,boundary,intent,author_message_id:author.id,round:index,allow_followup:allowFollowup,queries:[...queries],candidate_ids:passages.filter(p=>!p.candidate_id.startsWith('chapter-')).map(p=>p.candidate_id),historical_reference_ids:[...history],candidates:(search as BookSearchResult|null)?.candidates??[],selection};
    input.extensions={chapter_tools:[...chapterRequests],chat_options:options.chatOptions??DEFAULT_CHAT_OPTIONS,web_search_ids:webResults.map(r=>r.id),web_enabled:!!options.webSearch&&webAttempts.size<LIMITS.webSearches,tool_feedback:toolFeedback.slice(-12)};
    last={input,segments,context:conversationWorkspaceContext(initial,passages,author.id),signal,chapterCatalogue:chapterCatalogue(initial),toolResults:[...chapterResults],chatContext:chatContext(initial.workspace!.document),webResults:[...webResults]};
    await check();options.progress?.(`Considering ${passages.length} original passage packages (round ${index+1} of ${LIMITS.rounds})…`);
    rounds++;transmitted+=units;
    const response=await abortable(options.provider.respond(last),signal);await check();
    const result=parseConversationReply(response,last,options.provider.label,initial);
    if(result.kind==='answer')return finish(result.reply,result.citations,result.outcome,result.referenceAction,result.webSources);
    if(!allowFollowup){notice('The assistant requested more reading after the bounded search budget ended. No unsupported answer or notebook update was applied.');break;}
    if(result.kind==='tools'){
      for(const call of result.calls){await check();
        if(call.kind==='invalid'){toolFailed(call.name,call.error);continue;}
        if(call.kind==='web'){
          if(webAttempts.has(call.search_query)){const error=webAttempts.get(call.search_query);if(error)toolFailed('web_search',`This query previously failed: ${error}. No verified result is available.`);else{toolSucceeded('web_search');feedback('This web search already completed; its cached results remain in web_research. Continue with other tools as needed, or answer.');}continue;}
          if(!options.webSearch||webAttempts.size>=LIMITS.webSearches){toolFailed('web_search','Web search is unavailable or its query limit was reached. Use cached results or another available tool.');continue;}
          options.progress?.(`Searching the web: ${call.search_query}`);
          webAttempts.set(call.search_query,undefined);
          try{webResults.push(await abortable(options.webSearch!(call.search_query,boundary,signal),signal));toolSucceeded('web_search');notice(`Web search: ${call.search_query}. External research is not manuscript evidence.`);}
          catch(e){await check();const error=e instanceof Error?e.message:'service unavailable';webAttempts.set(call.search_query,error);toolFailed('web_search',`${error}. No web evidence was supplied.`);}
        }else{
          const name=call.request.kind==='grep'?'grep_chapter':'read_chapter';
          if(chapterRequests.some(t=>chapterToolKey(t)===chapterToolKey(call.request))){toolSucceeded(name);feedback('The requested chapter tool already completed. Its cached result remains in chapter_tool_results and sources. Continue with the next page or another tool as needed; no duplicate read is necessary.');continue;}
          if(chapterRequests.length>=LIMITS.chapterTools){toolFailed(name,'The chapter-tool call limit was reached. Use existing chapter results or another available tool.');continue;}
          options.progress?.(call.request.kind==='grep'?`Searching saved chapter text for “${call.request.pattern}”…`:'Reading the saved chapter…');
          const state=await check();let tool:ChapterToolResult;try{tool=await handle.chapterTool({expected:await retrievalBoundary(state),tool:call.request});}catch(error){await check();toolFailed(name,error instanceof Error?error.message:'invalid request');continue;}await check();
          const additions=tool.passages.filter(p=>!passages.some(old=>old.candidate_id===p.candidate_id)),next=[...passages,...additions];
          if(next.length>LIMITS.packages||conversationSegments(next).reduce((n,s)=>n+s.text.length,0)>LIMITS.sourceUnits){toolFailed(name,'Requested chapter page exceeds the remaining reading context or passage limit. Use a narrower page, grep, or another available tool; existing sources remain available.');continue;}
          chapterRequests.push(call.request);chapterResults.push(tool);passages.push(...additions);
          toolSucceeded(name);
          notice(`${call.request.kind==='grep'?`${call.request.kind==='grep'&&call.request.regex?'Regex':'Literal'} search: ${tool.total} matches across ${tool.scanned_chapters} chapters`:`Chapter read: ${tool.total} UTF-16 units`}; ${tool.next===null?'no further page':'more results available at '+tool.next}.`);
        }
      }
    }else if(result.kind==='search'){
      if(await find(result.query))await read(search!.candidates.filter(c=>!passages.some(p=>p.candidate_id===c.key)).slice(0,4).map(c=>c.key));
    }else{
      if(result.candidateIds.every(id=>passages.some(p=>p.candidate_id===id)))feedback('Those passages are already read; use the cached sources or continue with another tool.');
      else await read(result.candidateIds);
    }
    const progressAfter=queries.length+chapterRequests.length+webAttempts.size+conversationSegments(passages).reduce((n,s)=>n+s.text.length,0);
    stalledRounds=progressAfter>progressBefore?0:stalledRounds+1;
    if(stalledRounds===2)feedback('TOOL PROGRESS WARNING: Recent tool calls are not adding new results. Adjust the query, chapter/page, pattern or tool choice instead of repeating unchanged calls, or use the cached results to answer. Tools remain available while you correct your approach.',true);
    if(stalledRounds>=LIMITS.stalledRounds){forceAnswer=true;feedback(`Tool calls made no progress for ${LIMITS.stalledRounds} consecutive rounds. Stop this loop and give the best answer or notebook update supported by existing context, explaining any limitation.`,true);}
  }
  const ctx=last?.context??conversationWorkspaceContext(await check(),passages,author.id);
  const reply:WorkspaceReply={mode:intent==='onboarding'?'onboarding':'conversation',context:ctx,reply:'I could not complete a supported answer within this bounded search. The passages opened are listed in the reading scope; this does not establish that the information is absent from the book. Try a more specific question or identify the character or event.',question:'',brief_proposals:[],findings:[],beats:[],links:[],documentation_updates:[]};
  return finish(reply,[],'limited',null);
}
