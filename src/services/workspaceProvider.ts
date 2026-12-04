import { quoteRetrievedSegment } from '../domain/sourceRetrieval';
import { utf16Boundary } from '../domain/sourceContracts';
import { assertReferenceEpoch, tagNewWorkspaceRecords, libraryFor } from '../domain/referenceLibrary';
import { parseDocumentationUpdates, applyDocumentationUpdates, recordDocumentationEvent, suggestInstead } from '../domain/documentation';
import type { DocumentationUpdate } from '../domain/documentation';
import type { EvidenceAnchor } from '../domain/types';
import { exactKeys, authorMessageSource, checkAuthorMessageSource, messageIsTentative } from '../domain/sourceContracts';
import { BRIEF_FIELDS, LINK_KINDS, id } from '../domain/workspace';
import type { AuthorWorkspace, BriefProposal, EditorialFinding, NarrativeLink, StoryBeat, WorkspaceContext, WorkspaceMode } from '../domain/workspace';
import { isRecord, parseChatResponse } from './chatResponse';
import type { ChatResponse } from './chatResponse';
export interface WorkspaceRequest {
    mode: WorkspaceMode;
    instruction: string;
    context: WorkspaceContext;
    signal: AbortSignal;
}
export interface WorkspaceReply {
    documentation_updates?: DocumentationUpdate[];
    thread_assignments?:Array<{collection:"beat"|"link";id:string;title:string|null}>;
    mode?: WorkspaceMode;
    context?: WorkspaceContext;
    reply: string;
    question: string;
    brief_proposals: BriefProposal[];
    findings: EditorialFinding[];
    beats: StoryBeat[];
    links: NarrativeLink[];
}
const text = (v: unknown, max = 12000): string => { if (typeof v !== 'string' || v.length > max || v.includes('\0'))
    throw new Error('The editor returned an invalid text field. Nothing was applied.'); return v; };
const list = (v: unknown, max = 20): unknown[] => { if (!Array.isArray(v) || v.length > max)
    throw new Error('The editor returned an invalid list. Nothing was applied.'); return v; };
const object = (v: unknown): Record<string, unknown> => { if (!isRecord(v))
    throw new Error('The editor returned a malformed object.'); return v; };
const oneOf = <T extends string>(v: unknown, allowed: readonly T[]): T => { if (typeof v !== 'string' || !allowed.includes(v as T))
    throw new Error('The editor returned an unsupported option.'); return v as T; };
function source(raw: unknown, ctx: WorkspaceContext): EvidenceAnchor {
    const q = object(raw);
    exactKeys(q,['scene_id','block_id','exact_quote','prefix','suffix']);
    const sid = text(q.scene_id, 200), blockId = text(q.block_id, 200), quote = text(q.exact_quote, 12000), prefix = text(q.prefix??'', 1000), suffix = text(q.suffix??'', 1000);
    if(ctx.retrieved_segments){
      const found=new Map<string,EvidenceAnchor>();
      for(const segment of ctx.retrieved_segments){const s=segment.source;
        if(s.kind!=='manuscript'||s.anchor.scene_id!==sid||s.anchor.start_block_id!==blockId)continue;
        for(let at=0;at<=segment.text.length-quote.length;at++){
          if(!quote||!utf16Boundary(segment.text,at)||!utf16Boundary(segment.text,at+quote.length)||!segment.text.startsWith(quote,at))continue;
          const before=(at===0?s.anchor.prefix:'')+segment.text.slice(0,at),after=segment.text.slice(at+quote.length)+(at+quote.length===segment.text.length?s.anchor.suffix:'');
          if(!before.endsWith(prefix)||!after.startsWith(suffix))continue;
          const source=quoteRetrievedSegment(segment,at,at+quote.length);if(source.kind==='manuscript')found.set(`${sid}:${blockId}:${source.anchor.start_utf16}`,source.anchor);
        }
      }
      if(found.size!==1)throw new Error('A citation is absent or ambiguous in the actual fetched passages.');
      return [...found.values()][0];
    }
    const scene = ctx.sources.find(s => s.scene_id === sid);
    const block = scene?.blocks.find(b => b.id === blockId);
    if (!scene || !block || !quote)
        throw new Error('A cited passage was not in the selected source material. Nothing was applied.');
    const starts: number[] = [];
    for (let at = 0; at <= block.text.length - quote.length; at++)
        if (block.text.startsWith(quote, at) && block.text.slice(0, at).endsWith(prefix) && block.text.slice(at + quote.length).startsWith(suffix))
            starts.push(at);
    if (starts.length !== 1)
        throw new Error('A citation was absent or ambiguous. The editor must identify its exact occurrence.');
    const start = starts[0];
    return { anchor_id: id(), project_id: ctx.project_id, scene_id: sid, scene_revision: scene.revision, start_block_id: blockId, end_block_id: blockId, start_utf16: start, end_utf16: start + quote.length, exact_quote: quote, prefix, suffix, source_content_hash: scene.content_hash, resolution_status: 'exact' };
}
function sources(raw: unknown, ctx: WorkspaceContext, min = 1): EvidenceAnchor[] { const a = list(raw, 12); if (a.length < min)
    throw new Error('An editorial finding needs a manuscript citation.'); return a.map(x => source(x, ctx)); }
function sceneId(raw: unknown, ctx: WorkspaceContext): string { const sid = text(raw, 200); if (!ctx.sources.some(s => s.scene_id === sid))
    throw new Error('A suggested scene was outside the reviewed source scope.'); return sid; }
export function parseWorkspaceReply(response: ChatResponse, req: WorkspaceRequest, producer: string): WorkspaceReply {
    const p = parseChatResponse(response, 180000);
    if (p.kind === 'error')
        throw new Error(p.message);
    if (p.kind === 'declined')
        throw new Error(p.reason);
    const raw = p.proposal;
    if (!['workspace-1','workspace-2'].includes(raw.schema_version as string))
        throw new Error('Unsupported editorial response version.');
    if (Object.keys(raw).some(k => !['schema_version', 'reply', 'question', 'brief_proposals', 'findings', 'beats', 'links', 'documentation_updates'].includes(k)))
        throw new Error('The editor attempted an unsupported operation.');
    const documentation_updates=parseDocumentationUpdates(raw.documentation_updates,req.context,req.mode);
    const thread_assignments:Array<{collection:'beat'|'link';id:string;title:string|null}>=[];
    const threadNames=new Map((req.context.documentation?.thread_titles??[]).map(t=>[t.id,t.title]));
    for(const [index,update] of documentation_updates.entries()){if(update.kind==='thread')threadNames.set(update.id??`new:${index}`,update.title);else if(update.kind==='retire'&&update.collection==='threads')threadNames.delete(update.id);}
    const recordId=(rawId:unknown,collection:'beats'|'links')=>{
      if(rawId===undefined||rawId===null)return id();const value=text(rawId,200);
      if(!req.context.documentation?.record_ids[collection].includes(value))throw new Error('Unknown notebook record ID.');return value;
    };
    const threadAssignment=(rawTitle:unknown,collection:'beat'|'link',record:string)=>{
      if(rawTitle===undefined)return;
      const title=rawTitle===null?null:text(rawTitle,500);
      if(title!==null&&[...threadNames.values()].filter(t=>t===title).length!==1)throw new Error('Thread title is unknown or ambiguous.');
      thread_assignments.push({collection,id:record,title});
    };
    const brief_proposals = list(raw.brief_proposals, 10).map(x => { const a = object(x); exactKeys(a,['field','text','reason','status']); return { id: id(), field: oneOf(a.field, BRIEF_FIELDS), text: text(a.text), reason: text(a.reason), status: a.status===undefined?'tentative' as const:oneOf(a.status,['tentative','decided','open'] as const), decision: 'pending' as const, created_at: Date.now() }; });
    if(brief_proposals.some(p=>p.status==='decided')){
      const message=req.context.documentation?.author_message;
      if(!['conversation','onboarding'].includes(req.mode)||!message||message.role!=='author'||messageIsTentative(message.text))throw new Error('Only conversation with a non-tentative actual author message may establish a decided brief.');
    }
    const findings = list(raw.findings, 12).map(x => {
        const f = object(x);
        exactKeys(f,['title','assessment','recommendation','tradeoffs','category','confidence','sources','affected_scene_ids']);
        if (req.mode === 'onboarding')
            throw new Error('Onboarding cannot issue manuscript findings.');
        const anchors = sources(f.sources, req.context);
        const title = text(f.title, 500);
        const category = oneOf(f.category, ['contradiction', 'execution', 'reader_effect', 'taste', 'opportunity'] as const);
        return { id: id(), fingerprint: [req.mode, category, title.toLowerCase().replace(/\W+/g, ' '), ...anchors.map(a => a.scene_id).sort()].join('|').slice(0, 1000), mode: (['onboarding','conversation','documentation'].includes(req.mode)?'continuity':req.mode) as EditorialFinding['mode'], title, assessment: text(f.assessment), recommendation: text(f.recommendation), tradeoffs: text(f.tradeoffs), category, confidence: oneOf(f.confidence, ['tentative', 'supported'] as const), status: 'open' as const, author_note: '', sources: anchors, affected_scene_ids: list(f.affected_scene_ids, 12).map(s => sceneId(s, req.context)), created_at: Date.now(), provider: producer };
    });
    const beats = list(raw.beats, 20).map(x => {
      const b=object(x);exactKeys(b,['id','title','description','layer','scene_id','time_label','chronology','status','thread_title','importance','sources']);const layer=oneOf(b.layer,['plan','manuscript'] as const),bid=recordId(b.id,'beats');
      const chronology=b.chronology??null;if(chronology!==null&&(typeof chronology!=='number'||!Number.isFinite(chronology)))throw new Error('Invalid chronology.');
      threadAssignment(b.thread_title,'beat',bid);
      return {id:bid,title:text(b.title,500),description:text(b.description),layer,
        status:b.status===undefined?(layer==='plan'?'planned' as const:'drafted' as const):oneOf(b.status,['planned','drafted','resolved','abandoned'] as const),
        scene_id:b.scene_id===null?null:sceneId(b.scene_id,req.context),time_label:text(b.time_label,500),chronology:chronology as number|null,
        thread_id:null,importance:oneOf(b.importance,['central','supporting','minor'] as const),origin:'assistant' as const,accepted:true,
        sources:sources(b.sources,req.context,layer==='manuscript'?1:0),created_at:Date.now()};
    });
    const links=list(raw.links,20).map(x=>{
      const l=object(x);exactKeys(l,['id','from_scene_id','to_scene_id','kind','explanation','thread_title','sources']);const from=sceneId(l.from_scene_id,req.context),to=sceneId(l.to_scene_id,req.context),lid=recordId(l.id,'links');
      if(from===to)throw new Error('A dependency must connect distinct scenes.');threadAssignment(l.thread_title,'link',lid);
      return {id:lid,from_scene_id:from,to_scene_id:to,kind:oneOf(l.kind,LINK_KINDS),explanation:text(l.explanation),thread_id:null,
        origin:'assistant' as const,accepted:true,sources:sources(l.sources,req.context)};
    });
    return { reply: text(raw.reply, 9000), question: text(raw.question, 2000), brief_proposals, findings, beats, links, mode:req.mode, context:req.context, documentation_updates,thread_assignments };
}
/** Applies validated metadata only. No editor, manuscript command, or repository
 * mutation method is available in this function. Publication is atomic in the
 * workspace store; malformed batches do not produce partial documentation. */
export function applyWorkspaceReply(w: AuthorWorkspace, reply: WorkspaceReply, producer: string, recordConversation = true): void {
    if(reply.context?.documentation?.reference_epoch!==undefined)assertReferenceEpoch(w,reply.context.documentation.reference_epoch);
    const before=structuredClone(w);
    const mode=reply.mode??'conversation';
    const authored=mode==='conversation'||mode==='onboarding';
    const message=reply.context?.documentation?.author_message;
    const authorSource=authored&&message?authorMessageSource(reply.context!.project_id,message):undefined;
    if(authorSource)checkAuthorMessageSource(authorSource,{project_id:reply.context!.project_id,messages:w.messages});
    if (recordConversation)
        w.messages.push({ id: id(), role: 'assistant', text: reply.reply + (reply.question ? `\n\n${reply.question}` : ''), created_at: Date.now(), provider: producer });
    if(reply.documentation_updates?.length){
        if(!reply.context)throw new Error('Documentation update has no captured scope.');
        applyDocumentationUpdates(w,reply.documentation_updates,reply.context,mode,producer);
    }
    for (const p of reply.brief_proposals) {
        const old=w.brief[p.field];
        if(!authored&&old&&(old.origin==='author'||old.status==='decided')){if(old.text.trim()!==p.text.trim())suggestInstead(w,`brief:${p.field}`,p.reason,p.text,p.text);continue;}
        if(p.status==='decided'&&(!authorSource||messageIsTentative(message!.text)))throw new Error('Decision has no actual non-tentative author source.');
        const next={text:p.text,status:p.status??'tentative' as const,origin:'assistant' as const,...(p.status==='decided'&&authorSource?{decision_source:authorSource}:{})};
        recordDocumentationEvent(w,producer,mode,`brief:${p.field}`,p.reason,old,next);
        w.brief[p.field]=next;
        // Old proposals remain historical records, never an approval queue.
        for(const prior of w.brief_proposals)if(prior.field===p.field&&prior.decision==='pending')prior.decision='accepted';
    }
    for (const f of reply.findings) {
        const existing=w.findings.find(x=>x.fingerprint===f.fingerprint||(x.category===f.category&&x.title.toLowerCase()===f.title.toLowerCase()&&JSON.stringify([...x.affected_scene_ids].sort())===JSON.stringify([...f.affected_scene_ids].sort())));
        if (!existing) w.findings.push(f);
        else if (existing.status === 'open') {
            const status = existing.status, note = existing.author_note;
            Object.assign(existing, f, { id: existing.id, status, author_note: note });
        }
    }
    for (const b of reply.beats) {
        const existing=w.beats.find(x=>x.id===b.id||(x.title===b.title&&x.scene_id===b.scene_id&&x.layer===b.layer));
        if(existing?.origin==='author'&&!authored){if(existing.description!==b.description||existing.time_label!==b.time_label)suggestInstead(w,`beat:${existing.id}`,'Maintained story documentation',`${b.title}: ${b.description}${b.time_label?` (${b.time_label})`:''}`);continue;}
        const assignment=reply.thread_assignments?.find(a=>a.collection==='beat'&&a.id===b.id);
        const threadId=assignment?(assignment.title===null?null:w.threads.find(t=>t.title===assignment.title)?.id??null):existing?.thread_id??b.thread_id;
        const next={...b,reference_epoch:libraryFor(w.documentation.references,w.documentation.library).epoch,id:existing?.id??b.id,thread_id:threadId,created_at:existing?.created_at??b.created_at,accepted:true};
        recordDocumentationEvent(w,producer,mode,`beat:${next.id}`,'Maintained story documentation',existing,next);
        if(existing)Object.assign(existing,next);else w.beats.push(next);
    }
    for (const l of reply.links) {
        const existing=w.links.find(x=>x.id===l.id||(x.from_scene_id===l.from_scene_id&&x.to_scene_id===l.to_scene_id&&x.kind===l.kind));
        if(existing?.origin==='author'&&!authored){if(existing.explanation!==l.explanation)suggestInstead(w,`link:${existing.id}`,'Maintained narrative relationship',l.explanation);continue;}
        const assignment=reply.thread_assignments?.find(a=>a.collection==='link'&&a.id===l.id);
        const threadId=assignment?(assignment.title===null?null:w.threads.find(t=>t.title===assignment.title)?.id??null):existing?.thread_id??l.thread_id;
        const next={...l,reference_epoch:libraryFor(w.documentation.references,w.documentation.library).epoch,id:existing?.id??l.id,thread_id:threadId,accepted:true};
        recordDocumentationEvent(w,producer,mode,`link:${next.id}`,'Maintained narrative relationship',existing,next);
        if(existing)Object.assign(existing,next);else w.links.push(next);
    }
    if(mode==='conversation'||mode==='onboarding')w.onboarding_complete=true;
    tagNewWorkspaceRecords(before,w);
}
