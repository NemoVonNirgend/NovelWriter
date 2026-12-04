import {runDocumentationTools} from './documentationTools';
import type {DocumentationToolProgress} from './documentationTools';
import type {WorkspaceContext} from '../domain/workspace';
import type { ConversationRound, ConversationProvider } from './conversationCoordinator';
import type { ConversationBoundary } from '../domain/conversation';
import type { WebSearchResult } from './modelTools';
import type { WritingTask, ToolPermission, WritingPermissions } from '../domain/writingTools';
import { parseWritingToolsReply } from './writingToolsProvider';
import type { WritingToolsRequest, WritingToolsReply } from './writingToolsProvider';
import type { WorkspaceRequest, WorkspaceReply } from './workspaceProvider';
import { parseWorkspaceReply } from './workspaceProvider';
// A project-instance-bound native capability. No key, endpoint override, generic
// HTTP primitive, or process-environment contents cross this interface.
import contract from '../../shared/provider-contract.json';
import runtime from '../../shared/ai-runtime.json';
import type { ChatResponse } from './chatResponse';
import { recordUsage } from './aiUsage';
import { createLiveProvider } from './liveProvider';
import { createLiveRevisionProvider } from './liveRevisionProvider';
import type { AnalysisProvider } from './provider';
import type { RevisionProvider, RevisionInput } from './revisionProvider';
export type NativeInvoke = <T>(command:string, args?:Record<string,unknown>) => Promise<T>;
export interface NativeConnection { config_id:string; model:string; endpoint:string; provider?:string; provider_label?:string }
/** Public provider table entry (no secrets, no internal flags). */
export interface ProviderInfo { id:string; label:string; group:'popular'|'more'|'local'; local?:boolean; wire:'open_ai'|'anthropic'|'gemini'; base:string; key_url:string; key_hint:string; lists_models:boolean; suggested_models:string[] }
/** Kinds of work that can be sent to their own model in Advanced mode. */
export type AiTask = 'chat'|'reading'|'editing'|'proofreading'|'summaries';
export const AI_TASKS: ReadonlyArray<{task:AiTask; label:string; hint:string}> = [
  {task:'chat', label:'Chat and story notes', hint:'Conversation, scene help, chapter reviews, validating lines.'},
  {task:'reading', label:'Reading the manuscript', hint:'Builds the story bible from saved scenes.'},
  {task:'editing', label:'Rewrites and suggestions', hint:'Alternatives for a selected passage.'},
  {task:'proofreading', label:'Proofreading', hint:'Checks each saved scene for wrong words and grammar. A small, fast model is enough.'},
  {task:'summaries', label:'Chapter synopses', hint:'Short summaries of finished chapters.'},
];
export interface RouteSetting { provider_id:string; model:string; base_url?:string|null }
export interface AssistantSettings { provider_id:string; model:string; base_url?:string|null; advanced?:boolean; routes?:Partial<Record<AiTask,RouteSetting>> }
export interface PublicRoute { task:AiTask; provider:string; provider_label:string; endpoint:string; model:string }
/** Routes that apply: only in Advanced mode, only tasks with a model chosen. */
export function activeRoutes(settings:AssistantSettings):Array<RouteSetting&{task:AiTask}>{
  if(!settings.advanced||!settings.routes)return [];
  return AI_TASKS.flatMap(({task})=>{const r=settings.routes?.[task];return r&&r.provider_id&&r.model?[{task,...r}]:[];});
}
export interface CredentialStatus { keychain_available:boolean; saved:Record<string,boolean> }
/** App-level assistant setup: provider choice, write-only keys, model list.
 *  Not tied to a project session. A key goes in and never comes back out. */
export function createAssistantSetup(invoke:NativeInvoke){
  return {
    providers:()=>invoke<ProviderInfo[]>('ai_providers'),
    credentials:()=>invoke<CredentialStatus>('ai_credentials'),
    saveKey:(providerId:string,key:string)=>invoke<'keychain'|'session'>('ai_save_key',{providerId,key}),
    forgetKey:(providerId:string)=>invoke<void>('ai_forget_key',{providerId}),
    listModels:(providerId:string,baseUrl?:string|null)=>invoke<string[]>('ai_list_models',{providerId,baseUrl:baseUrl??null}),
    settings:()=>invoke<AssistantSettings|null>('ai_settings_get'),
    saveSettings:(settings:AssistantSettings)=>invoke<void>('ai_settings_set',{settings}),
  };
}
export type AssistantSetupApi = ReturnType<typeof createAssistantSetup>;
/** Pick a sensible default model: the first suggestion the account can see
 *  (prefix match, so dated IDs like claude-sonnet-4-5-20250929 count). */
export function defaultModel(provider:ProviderInfo|undefined, available:string[]):string{
  if(!provider)return available[0]??'';
  for(const s of provider.suggested_models){const hit=available.find(m=>m===s||m.startsWith(s+'-')||m.startsWith(s));if(hit)return hit;}
  return available[0]??provider.suggested_models[0]??'';
}
export type NativeAnalysisScope = {kind:'project'} | {kind:'scene'; scene_id:string; revision:number};
export interface NativeAiStatus { web_search_available?:boolean;routes?:PublicRoute[]; credential_available:boolean; connection:NativeConnection|null; analysis_scope:NativeAnalysisScope|null; revisions_enabled:boolean; workspace_enabled?:boolean; active_requests:number; writing_tools?:WritingPermissions }
export interface NativeAiClient {
  webSearch(connection:NativeConnection,boundary:ConversationBoundary,search_query:string,enabled:boolean,signal:AbortSignal):Promise<WebSearchResult>;
  status():Promise<NativeAiStatus>;
  authorizeTools(connection:NativeConnection,task:WritingTask,mode:ToolPermission):Promise<void>;
  writingTools(connection:NativeConnection,input:WritingToolsRequest):Promise<WritingToolsReply>;
  configure(settings:AssistantSettings):Promise<NativeConnection>;
  setRoutes(connection:NativeConnection, settings:AssistantSettings):Promise<PublicRoute[]>;
  authorize(connection:NativeConnection, scope:NativeAnalysisScope):Promise<string>;
  enableRevisions(connection:NativeConnection, enabled:boolean):Promise<void>;
  enableWorkspace(connection:NativeConnection, enabled:boolean):Promise<void>;
  workspace(connection:NativeConnection,input:WorkspaceRequest,onProgress?:(progress:NativeStreamProgress)=>void,tools?:{commit:(reply:WorkspaceReply)=>Promise<{context:WorkspaceContext;noteId?:string}>;activity:(progress:DocumentationToolProgress)=>void}):Promise<WorkspaceReply>;
  conversation(connection:NativeConnection,onProgress?:(progress:NativeStreamProgress)=>void):ConversationProvider;
  pause():Promise<void>; disconnect():Promise<void>;
  extraction(connection:NativeConnection, grantId:string):AnalysisProvider;
  revision(connection:NativeConnection):RevisionProvider;
  retire():void;
}
export interface NativeStreamProgress { phase:'thinking'|'answer'|'context'; received_chars:number;reasoning_chars?:number;stream_updates?:number;request_elapsed_ms?:number;input_tokens?:number;reasoning_delta?:string;reasoning_request_id?:string }
type StreamChannelFactory = (receive:(progress:NativeStreamProgress)=>void)=>unknown;
export const NATIVE_REQUEST_TIMEOUT_MS = runtime.request_timeout_ms + runtime.frontend_grace_ms;
export function createNativeAiClient(invoke:NativeInvoke, sessionEpoch:number, createChannel?:StreamChannelFactory):NativeAiClient {
  let retired = false;
  const controllers = new Set<AbortController>();
  const check = () => { if (retired) throw {code:'configuration'}; };
  const call = <T>(command:string, args:Record<string,unknown> = {}) => { check(); return invoke<T>(command, { ...args, sessionEpoch }); };
  async function request(command:string, args:Record<string,unknown>, signal:AbortSignal,onProgress?:(progress:NativeStreamProgress)=>void):Promise<ChatResponse> {
    check(); if (signal.aborted) throw {code:'cancelled'};
    const own = new AbortController(); controllers.add(own);
    let ticket: string | null = null;
    let expired = false;
    let settled = false;
    let rejectAbort: (x: unknown) => void = () => {};
    const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
    // Observe immediately: cancellation can arrive while preparation is held.
    void aborted.catch(() => undefined);
    const cancelNative = () => { if (ticket) void invoke('ai_cancel', {sessionEpoch, requestId:ticket}).catch(() => undefined); };
    const onAbort = () => own.abort();
    const onOwnAbort = () => { cancelNative(); rejectAbort({code:expired?'timeout':'cancelled'}); };
    signal.addEventListener('abort', onAbort, {once:true}); own.signal.addEventListener('abort', onOwnAbort, {once:true});
    const timer = setTimeout(() => { expired = true; own.abort(); }, NATIVE_REQUEST_TIMEOUT_MS);
    const progress = onProgress && createChannel?.(update => {
      if (!settled && !signal.aborted && !own.signal.aborted && !retired &&
          (update.phase === 'thinking' || update.phase === 'answer'||update.phase==='context'&&Number.isSafeInteger(update.input_tokens)&&update.input_tokens!>=0&&update.input_tokens!<=8_000_000) &&
          Number.isSafeInteger(update.received_chars) && update.received_chars >= 0 && update.received_chars <= 800_000 &&
          [update.reasoning_chars,update.stream_updates].every(n=>n===undefined||Number.isSafeInteger(n)&&n>=0&&n<=32_000_000) &&
          (update.reasoning_delta===undefined||typeof update.reasoning_delta==='string'&&update.reasoning_delta.length<=32_000_000)&&
          (update.request_elapsed_ms===undefined||Number.isSafeInteger(update.request_elapsed_ms)&&update.request_elapsed_ms>=0&&update.request_elapsed_ms<=86_400_000)) onProgress(update.reasoning_delta===undefined?update:{...update,reasoning_request_id:ticket??undefined});
    });
    try {
      if (signal.aborted || retired) throw {code:'cancelled'};
      // No network during prepare. If a cancelled preparation returns later,
      // its continuation cancels the native ticket without ever running it.
      const preparation = call<{request_id:string}>(command, args).then(prepared => {
        ticket = prepared.request_id;
        if (settled || signal.aborted || own.signal.aborted || retired) cancelNative();
        return prepared;
      });
      await Promise.race([preparation, aborted]);
      if (signal.aborted || own.signal.aborted || retired) throw {code:expired?'timeout':'cancelled'};
      const result = await Promise.race([call<ChatResponse>('ai_run', {requestId:ticket,...(progress ? {progress} : {})}), aborted]);
      if (signal.aborted || own.signal.aborted || retired) throw {code:expired?'timeout':'cancelled'};
      recordUsage(command, result);   // counts only, kept on this computer
      return result;
    } finally {
      settled = true; clearTimeout(timer);
      signal.removeEventListener('abort', onAbort); own.signal.removeEventListener('abort', onOwnAbort);
      controllers.delete(own);
    }
  }

  return {
    webSearch:async(c,boundary,search_query,enabled,signal)=>{
      check();if(!search_query.trim()||search_query.length>500)throw new Error('An explicit search_query is required.');
      if(signal.aborted)throw {code:'cancelled'};
      const own=new AbortController(),requestId=`web-${crypto.randomUUID()}`;controllers.add(own);
      const cancel=()=>own.abort();
      signal.addEventListener('abort',cancel,{once:true});
      let rejectAbort!:(v:unknown)=>void;const stopped=new Promise<never>((_,reject)=>{rejectAbort=reject;});
      own.signal.addEventListener('abort',()=>{void invoke('ai_cancel',{sessionEpoch,requestId}).catch(()=>undefined);rejectAbort({code:'cancelled'});},{once:true});
      try{return await Promise.race([call<WebSearchResult>('ai_web_search',{configId:c.config_id,boundary,searchQuery:search_query,enabled,requestId}),stopped]);}
      finally{signal.removeEventListener('abort',cancel);controllers.delete(own);}
    },
    status:()=>call('ai_status'),
    authorizeTools:(c,task,mode)=>call('ai_authorize_tools',{configId:c.config_id,task,mode}),
    writingTools:async(c,input)=>{
      const ctx=input.context;
      const raw=await request('ai_prepare_tools',{configId:c.config_id,task:ctx.task,targetId:ctx.target_id,automatic:input.automatic,workspaceRevision:ctx.workspace_revision,structureRevision:ctx.structure_revision,sources:ctx.sources.map(s=>({scene_id:s.scene_id,revision:s.revision,content_hash:s.content_hash}))},input.signal);
      if(input.signal.aborted)throw new Error('Writing assistance cancelled.');return parseWritingToolsReply(raw,input,`${c.provider_label??'Assistant'} · ${c.model}`);
    },
    configure:(st)=>call('ai_configure',{providerId:st.provider_id,model:st.model,baseUrl:st.base_url??null}),
    setRoutes:(c,st)=>call('ai_set_routes',{configId:c.config_id,routes:activeRoutes(st).map(r=>({task:r.task,provider_id:r.provider_id,model:r.model,base_url:r.base_url??null}))}),
    authorize:async (c,scope)=>(await call<{grant_id:string}>('ai_authorize_analysis',{configId:c.config_id,scope})).grant_id,
    enableRevisions:(c,enabled)=>call('ai_enable_revisions',{configId:c.config_id,enabled}),
    enableWorkspace:(c,enabled)=>call('ai_enable_workspace',{configId:c.config_id,enabled}),
    workspace:async(c,input,onProgress,tools)=>{
      if(input.context.reference_tool_mode){
        if(!tools)throw new Error('Reference tools require a guarded notebook saver.');
        const diagnosticRunId=`doc-${crypto.randomUUID()}`;
        const log=(kind:string,data:unknown)=>invoke<void>('ai_diagnostic_event',{runId:diagnosticRunId,kind,data}).catch(()=>undefined);
        return runDocumentationTools({log,request:input,producer:`${c.provider_label??'Assistant'} · ${c.model}`,guard:()=>{check();if(input.signal.aborted)throw new Error('Document tools cancelled.');},commit:tools.commit,progress:tools.activity,
          respond:(context,trace)=>request('ai_prepare_workspace',{configId:c.config_id,mode:input.mode,instruction:input.instruction,workspaceRevision:context.workspace_revision,structureRevision:context.structure_revision,referenceScope:context.reference_scope??null,sources:[],documentationToolTrace:trace,diagnosticRunId},input.signal,onProgress)}).catch(async error=>{await log('run_error',{error:error instanceof Error?error.message:'Native tool run failed'});throw error;});
      }
      const raw=await request('ai_prepare_workspace',{configId:c.config_id,mode:input.mode,instruction:input.instruction,
        workspaceRevision:input.context.workspace_revision,structureRevision:input.context.structure_revision,referenceScope:input.context.reference_scope??null,
        sources:input.context.sources.map(s=>({scene_id:s.scene_id,revision:s.revision,content_hash:s.content_hash}))},input.signal,onProgress);
      if(input.signal.aborted)throw new Error('Editorial request cancelled.');
      return parseWorkspaceReply(raw,input,`${c.provider_label??'Assistant'} · ${c.model}`);
    },
    conversation:(c,onProgress)=>({label:`${c.provider_label??'Assistant'} · ${c.model}`,respond:(round:ConversationRound)=>{
      const {candidates,...input}=round.input;
      return request('ai_prepare_conversation',{configId:c.config_id,input:{...input,candidate_keys:candidates.map(c=>c.key)}},round.signal,onProgress);
    }}),
    pause:async ()=>{ for(const c of controllers)c.abort(); await call('ai_pause'); },
    disconnect:async ()=>{ for(const c of controllers)c.abort(); await call('ai_disconnect'); },
    extraction:(c,grantId)=>createLiveProvider({endpoint:contract.endpoint,model:c.model,timeoutMs:NATIVE_REQUEST_TIMEOUT_MS}, async req=>{
      if (!req.source) throw {code:'configuration'};
      return request('ai_prepare_extraction',{configId:c.config_id,grantId,
        sceneId:req.source.sceneId,revision:req.source.revision,contentHash:req.source.contentHash},req.signal);
    }),
    revision:c=>createLiveRevisionProvider(c.model,(input:RevisionInput)=>request('ai_prepare_revision',{
      configId:c.config_id, text:input.text, intent:input.intent, instruction:input.instruction, paragraphCount:input.paragraphCount ?? 1,
    },input.signal)),
    retire:()=>{ retired=true; for (const c of controllers)c.abort(); },
  };
}
