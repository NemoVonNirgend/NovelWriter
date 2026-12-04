import referenceLimits from '../../shared/reference-limits.json';
import { validateConversationEvidence, checkConversationMessage } from './conversation';
import { validateChatMemory } from './chatContext';
import type { ChatMemory } from './chatContext';
import type { ConversationEvidence } from './conversation';
import { emptyDocumentation, validateDocumentation, validateDocumentationReferences, referenceContext } from './documentation';
import type { DocumentationState } from './documentation';
import { activeReferences, libraryFor } from './referenceLibrary';
import type { SuppliedReference } from './referenceLibrary';
import { exactKeys, parseSourceDescriptor } from './sourceContracts';
import type { AuthorMessageSource } from './sourceContracts';
import { validateWritingRecords, writingRecordAnchors } from './writingTools';
import type { MechanicsRun, ChapterSynthesis } from './writingTools';
/** AI-maintained documentation. Author intent arrives through conversation; prose remains author-owned. */
import type { EvidenceAnchor, ProjectState, Scene } from './types';
import { blocksFromDoc, parseDoc, wordCount } from './editorProjection';
export const BRIEF_FIELDS = ['premise', 'reader_experience', 'protagonist', 'central_relationship', 'conflict', 'scope', 'ending', 'themes', 'pitch', 'open_questions'] as const;
export type BriefField = typeof BRIEF_FIELDS[number];
export const BRIEF_LABELS: Record<BriefField, string> = {
    premise: 'The idea', reader_experience: 'The reading experience', protagonist: 'Who we follow',
    central_relationship: 'The central relationship', conflict: 'What puts pressure on them', scope: 'This book’s boundaries',
    ending: 'A possible destination', themes: 'Questions the story explores', pitch: 'How to describe the book', open_questions: 'Notes & open questions',
};
export interface BriefEntry {
    reference_epoch?:number;
    text: string;
    status: 'tentative' | 'decided' | 'open';
    origin: 'author' | 'assistant';
    decision_source?: AuthorMessageSource;
}
export interface BriefProposal {
    id: string;
    field: BriefField;
    text: string;
    reason: string;
    decision: 'pending' | 'accepted' | 'rejected';
    status?: 'tentative' | 'decided' | 'open';
    created_at: number;
}
export interface ConversationMessage {
    removed?:{group:string;at:number};
    edit_of?:string;
    request_context?:{selection:{text:string;label:string}|null;historical_reference_ids:string[]};
    delivery?: 'pending'|'failed'|'answered';
    error?: string;
    web_sources?:Array<{title:string;url:string;search_query:string}>;
    evidence?: ConversationEvidence;
    reference_epoch?:number;
    id: string;
    role: 'author' | 'assistant';
    text: string;
    created_at: number;
    provider: string;
}
export interface SceneNote {
    reference_epoch?:number;
    scene_id: string;
    pov: string;
    time_label: string;
    chronology: number | null;
    purpose: string;
    status: 'todo' | 'draft' | 'revising' | 'ready';
    author_summary: string;
    notes: string;
    /** A colour the author gives the scene's card (a storyline, a point of view, anything). */
    label?: SceneLabel;
    /** How long the author means the scene to be, in words. */
    target_words?: number;
}
export const SCENE_LABELS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'] as const;
export type SceneLabel = typeof SCENE_LABELS[number];
export const SCENE_STATUSES: ReadonlyArray<readonly [SceneNote['status'], string]> = [['todo', 'To do'], ['draft', 'Draft'], ['revising', 'Revising'], ['ready', 'Done']];
export interface StoryBeat {
    reference_epoch?:number;
    id: string;
    title: string;
    description: string;
    layer: 'plan' | 'manuscript';
    status: 'planned' | 'drafted' | 'resolved' | 'abandoned';
    scene_id: string | null;
    time_label: string;
    chronology: number | null;
    thread_id: string | null;
    importance: 'central' | 'supporting' | 'minor';
    origin: 'author' | 'assistant';
    accepted: boolean;
    sources: EvidenceAnchor[];
    created_at: number;
}
export interface StoryThread {
    category?:'open_question';
    reference_epoch?:number;
    id: string;
    title: string;
    question: string;
    importance: 'central' | 'supporting' | 'minor';
    status: 'open' | 'resolved' | 'deliberately_open';
    notes: string;
}
export const LINK_KINDS = ['causal', 'emotional', 'setup_payoff', 'knowledge', 'thematic', 'reframes', 'converges'] as const;
export type LinkKind = typeof LINK_KINDS[number];
export interface NarrativeLink {
    reference_epoch?:number;
    id: string;
    from_scene_id: string;
    to_scene_id: string;
    kind: LinkKind;
    explanation: string;
    thread_id: string | null;
    origin: 'author' | 'assistant';
    accepted: boolean;
    sources: EvidenceAnchor[];
}
export type ReviewMode = 'continuity' | 'development' | 'pacing' | 'scene_help';
export type WorkspaceMode = ReviewMode | 'onboarding' | 'conversation' | 'documentation';
export interface EditorialFinding {
    recheck_root_id?:string;
    recheck_history?:Array<{root_id:string;status:string;author_note:string;at:number;reason:string}>;
    reference_epoch?:number;
    id: string;
    fingerprint: string;
    mode: ReviewMode;
    title: string;
    assessment: string;
    recommendation: string;
    tradeoffs: string;
    category: 'contradiction' | 'execution' | 'reader_effect' | 'taste' | 'opportunity';
    confidence: 'tentative' | 'supported';
    status: 'open' | 'acknowledged' | 'addressed' | 'accepted_tradeoff' | 'dismissed';
    author_note: string;
    sources: EvidenceAnchor[];
    affected_scene_ids: string[];
    created_at: number;
    provider: string;
}
export interface EntityProfile {
    reference_epoch?:number;
    entity_id: string;
    preferred_name: string;
    notes: string;
}
export interface AuthorPreferences {
    progress_timezone?: string;
    recognize_chapter_headings?: boolean;
    pause_help?: boolean;
    /** The author let the assistant read this book. Remembered with the book; one switch turns it off. */
    assistant_enabled?: boolean;
    /** Version of the expanded reference-reading and automatic notebook scope. */
    authority_contract_version?: 1;
    feedback: 'requested' | 'chapter_end';
    preserve_fragments: boolean;
    preserve_voice: boolean;
    custom_rules: string;
    target_words: number;
    daily_goal: number;
    line_spacing: 'comfortable' | 'spacious';
}
export interface ReviewRun {
    id:string; mode:ReviewMode; created_at:number; completed_at:number; provider:string;
    instruction:string; assessment:string; outcome:'completed'|'failed'|'cancelled'|'stale';
    sources:Array<{scene_id:string;revision:number;content_hash:string}>;
    structure_revision:number; workspace_revision:number; finding_ids:string[];
}
export interface AuthorWorkspace {
    chat_memory?:ChatMemory;
    documentation: DocumentationState;
    mechanics_runs: MechanicsRun[];
    chapter_summaries: ChapterSynthesis[];
    schema_version: 1;
    brief: Partial<Record<BriefField, BriefEntry>>;
    messages: ConversationMessage[];
    brief_proposals: BriefProposal[];
    scene_notes: SceneNote[];
    beats: StoryBeat[];
    threads: StoryThread[];
    links: NarrativeLink[];
    findings: EditorialFinding[];
    review_runs: ReviewRun[];
    entity_profiles: EntityProfile[];
    preferences: AuthorPreferences;
    onboarding_complete: boolean;
}
export interface WorkspaceEnvelope {
    revision: number;
    document: AuthorWorkspace;
}
export const emptyWorkspace = (): AuthorWorkspace => ({ documentation: emptyDocumentation(), mechanics_runs: [], chapter_summaries: [], schema_version: 1, brief: {}, messages: [], brief_proposals: [], scene_notes: [], beats: [], threads: [], links: [], findings: [], review_runs: [], entity_profiles: [],
    preferences: { recognize_chapter_headings: true, pause_help: false, feedback: 'requested', preserve_fragments: true, preserve_voice: true, custom_rules: '', target_words: 80000, daily_goal: 500, line_spacing: 'comfortable' }, onboarding_complete: false });
export const newWorkspace = (): WorkspaceEnvelope => ({ revision: 0, document: emptyWorkspace() });
export const id = (): string => globalThis.crypto.randomUUID();
export function sortedScenes(state: ProjectState): Scene[] {
    const order = new Map(state.chapters.filter(c => !c.deleted).map(c => [c.chapter_id, c.order_index]));
    return state.scenes.filter(s => !s.deleted && order.has(s.chapter_id)).sort((a, b) => (order.get(a.chapter_id)! - order.get(b.chapter_id)!) || a.order_index - b.order_index || a.scene_id.localeCompare(b.scene_id));
}
export function sceneNote(w: AuthorWorkspace, sceneId: string): SceneNote {
    return w.scene_notes.find(n => n.scene_id === sceneId) ?? { scene_id: sceneId, pov: '', time_label: '', chronology: null, purpose: '', status: 'draft', author_summary: '', notes: '' };
}
export function sourceIsCurrent(source: EvidenceAnchor, state: ProjectState): boolean {
    const scene = state.scenes.find(s => s.scene_id === source.scene_id && !s.deleted);
    return !!scene && scene.revision === source.scene_revision && scene.content_hash === source.source_content_hash;
}
export function latestSummary(state: ProjectState, scene: Scene): string | null {
    return state.summaries.filter(s => s.scene_id === scene.scene_id && !s.stale && s.input_revision === scene.revision).sort((a, b) => b.created_at - a.created_at)[0]?.summary ?? null;
}
export function manuscriptWords(state: ProjectState): number { return sortedScenes(state).reduce((n, s) => n + wordCount(s.plain_text ?? ''), 0); }
/** Metadata invariants at the JS storage boundary. Rust independently validates the same shape. */
export function validateWorkspace(value: unknown): AuthorWorkspace {
    const bad = (s: string): never => { throw new Error(`Workspace: ${s}`); };
    const object = (x: unknown): Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : bad('expected an object');
    const text = (x: unknown, max = 12000): void => { if (typeof x !== 'string' || x.length > max || x.includes('\0'))
        bad('invalid or oversized text'); };
    const choice = (x: unknown, choices: readonly string[]): void => { if (typeof x !== 'string' || !choices.includes(x))
        bad('invalid choice'); };
    const bool = (x: unknown): void => { if (typeof x !== 'boolean')
        bad('expected boolean'); };
    const number = (x: unknown): void => { if (typeof x !== 'number' || !Number.isFinite(x))
        bad('expected finite number'); };
    const nullable = (x: unknown): void => { if (x !== null)
        text(x, 200); };
    const w = {...object(value)};
    exactKeys(w,['chat_memory','schema_version','documentation','mechanics_runs','chapter_summaries','brief','messages','brief_proposals','scene_notes','beats','threads','links','findings','review_runs','entity_profiles','preferences','onboarding_complete']);
    validateChatMemory(w.chat_memory);
    if(w.review_runs===undefined)w.review_runs=[];
    if(w.mechanics_runs===undefined)w.mechanics_runs=[];
    if(w.chapter_summaries===undefined)w.chapter_summaries=[];
    w.documentation=validateDocumentation(w.documentation);
    validateWritingRecords(w.mechanics_runs,w.chapter_summaries);
    if (w.schema_version !== 1)
        bad('unsupported schema');
    if (new TextEncoder().encode(JSON.stringify(w)).byteLength > referenceLimits.workspace_bytes)
        bad('document too large');
    const brief = object(w.brief);
    for (const [key, val] of Object.entries(brief)) {
        if (!BRIEF_FIELDS.includes(key as BriefField))
            bad('unknown brief field');
        const e = object(val);
        if(e.reference_epoch!==undefined&&(!Number.isSafeInteger(e.reference_epoch)||(e.reference_epoch as number)<0))bad('invalid reference epoch');
        text(e.text);
        choice(e.status, ['tentative', 'decided', 'open']);
        choice(e.origin, ['author', 'assistant']);
        if(e.decision_source!==undefined){const source=parseSourceDescriptor(e.decision_source);if(source.kind!=='author_message')bad('decision requires an author message source');}
    }
    if(!Array.isArray(w.review_runs)||w.review_runs.length>100)bad('invalid review history');
    const runIds=new Set<string>();
    for(const raw of w.review_runs as unknown[]){
      const r=object(raw);text(r.id,200);if(!r.id||runIds.has(r.id as string))bad('duplicate review run');runIds.add(r.id as string);
      choice(r.mode,['continuity','development','pacing','scene_help']);choice(r.outcome,['completed','failed','cancelled','stale']);
      text(r.provider,200);text(r.instruction,3000);text(r.assessment,12000);
      for(const k of ['created_at','completed_at','workspace_revision','structure_revision'])if(!Number.isSafeInteger(r[k])||(r[k] as number)<0)bad('invalid review metadata');
      if(!Array.isArray(r.sources)||r.sources.length>12||!Array.isArray(r.finding_ids)||r.finding_ids.length>12)bad('invalid review scope');
      const scenes=new Set<string>();for(const source of r.sources as unknown[]){const a=object(source);text(a.scene_id,200);if(scenes.has(a.scene_id as string)||!Number.isSafeInteger(a.revision)||(a.revision as number)<1||typeof a.content_hash!=='string'||!/^[a-f0-9]{64}$/.test(a.content_hash))bad('invalid reviewed revision');scenes.add(a.scene_id as string);}
      for(const f of r.finding_ids as unknown[])text(f,200);
    }
    const arrays = ['messages', 'brief_proposals', 'scene_notes', 'beats', 'threads', 'links', 'findings', 'entity_profiles'] as const;
    for (const key of arrays) {
        const a = w[key];
        if (!Array.isArray(a) || a.length > 2000)
            bad(`invalid ${key}`);
    }
    const sources = (x: unknown) => { if (!Array.isArray(x) || x.length > 30)
        bad('invalid sources'); for (const raw of x as unknown[]) {
        const a = object(raw);
        for (const key of ['anchor_id', 'project_id', 'scene_id', 'start_block_id', 'end_block_id', 'source_content_hash'])
            text(a[key], 200);
        for (const key of ['exact_quote', 'prefix', 'suffix'])
            text(a[key], 12000);
        number(a.scene_revision);
        number(a.start_utf16);
        number(a.end_utf16);
        for (const k of ['scene_revision', 'start_utf16', 'end_utf16'])
            if (!Number.isSafeInteger(a[k]))
                bad('invalid locator integer');
        choice(a.resolution_status, ['exact', 'relocated', 'stale', 'ambiguous', 'source_removed']);
        if ((a.scene_revision as number) < 1 || (a.start_utf16 as number) < 0 || (a.end_utf16 as number) < (a.start_utf16 as number))
            bad('invalid locator');
    } };
    for (const key of arrays) {
        const seen = new Set<string>();
        for (const raw of w[key] as unknown[]) {
            const r = object(raw);
            if(key==='messages'){
              if(r.removed!==undefined){const removed=object(r.removed);exactKeys(removed,['group','at']);text(removed.group,200);if(!removed.group||!Number.isSafeInteger(removed.at)||(removed.at as number)<0)bad('invalid deleted message');}
              if(r.edit_of!==undefined){text(r.edit_of,200);if(r.role!=='author'||!r.edit_of)bad('invalid edited message');}
              if(r.request_context!==undefined){const q=object(r.request_context);exactKeys(q,['selection','historical_reference_ids']);if(!Array.isArray(q.historical_reference_ids)||q.historical_reference_ids.length>12)bad('invalid retry source scope');for(const id of q.historical_reference_ids as unknown[])text(id,200);if(q.selection!==null){const s=object(q.selection);exactKeys(s,['text','label']);text(s.text,4000);text(s.label,500);}}
              if(r.delivery!==undefined)choice(r.delivery,['pending','failed','answered']);
              if(r.error!==undefined)text(r.error,1000);
              if(r.web_sources!==undefined){if(!Array.isArray(r.web_sources)||r.web_sources.length>20)bad('invalid web sources');for(const source of r.web_sources as unknown[]){const s=object(source);text(s.title,500);text(s.url,2000);text(s.search_query,500);const u=new URL(s.url as string);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)bad('invalid research URL');}}
            }
            if(r.reference_epoch!==undefined&&(!Number.isSafeInteger(r.reference_epoch)||(r.reference_epoch as number)<0))bad('invalid reference epoch');
            const ident = key === 'scene_notes' ? 'scene_id' : key === 'entity_profiles' ? 'entity_id' : 'id';
            text(r[ident], 200);
            if (!r[ident] || seen.has(r[ident] as string))
                bad(`duplicate ${key} identity`);
            seen.add(r[ident] as string);
            if (key === 'messages') {
                if(r.evidence!==undefined){validateConversationEvidence(r.evidence);if(r.role!=='assistant')bad('only assistant answers carry reading evidence');}
                choice(r.role, ['author', 'assistant']);
                text(r.text);
                text(r.provider, 200);
                number(r.created_at);
            }
            if (key === 'brief_proposals') {
                choice(r.field, BRIEF_FIELDS);
                text(r.text);
                text(r.reason);
                choice(r.decision, ['pending', 'accepted', 'rejected']);
                if(r.status!==undefined)choice(r.status,['tentative','decided','open']);
                number(r.created_at);
            }
            if (key === 'scene_notes') {
                for (const k of ['pov', 'time_label', 'purpose', 'author_summary', 'notes'])
                    text(r[k]);
                choice(r.status, ['todo', 'draft', 'revising', 'ready']);
                if (r.label !== undefined) choice(r.label, [...SCENE_LABELS]);
                if (r.target_words !== undefined && (!Number.isSafeInteger(r.target_words) || (r.target_words as number) < 1 || (r.target_words as number) > 1_000_000)) bad('invalid scene target');
                if (r.chronology !== null)
                    number(r.chronology);
            }
            if (key === 'beats') {
                text(r.title, 500);
                text(r.description);
                text(r.time_label);
                choice(r.layer, ['plan', 'manuscript']);
                choice(r.status, ['planned', 'drafted', 'resolved', 'abandoned']);
                nullable(r.scene_id);
                nullable(r.thread_id);
                choice(r.importance, ['central', 'supporting', 'minor']);
                choice(r.origin, ['author', 'assistant']);
                bool(r.accepted);
                sources(r.sources);
                number(r.created_at);
                if (r.chronology !== null)
                    number(r.chronology);
            }
            if (key === 'threads') {
                if(r.category!==undefined)choice(r.category,['open_question']);
                text(r.title, 500);
                text(r.question);
                text(r.notes);
                choice(r.importance, ['central', 'supporting', 'minor']);
                choice(r.status, ['open', 'resolved', 'deliberately_open']);
            }
            if (key === 'links') {
                text(r.from_scene_id, 200);
                text(r.to_scene_id, 200);
                if (r.from_scene_id === r.to_scene_id)
                    bad('a narrative dependency needs two different scenes');
                choice(r.kind, LINK_KINDS);
                text(r.explanation);
                nullable(r.thread_id);
                choice(r.origin, ['author', 'assistant']);
                bool(r.accepted);
                sources(r.sources);
            }
            if (key === 'findings') {
                if(r.recheck_root_id!==undefined)text(r.recheck_root_id,300);
                if(r.recheck_history!==undefined){if(!Array.isArray(r.recheck_history)||r.recheck_history.length>20)bad('invalid recheck history');for(const raw of r.recheck_history as unknown[]){const h=object(raw);exactKeys(h,['root_id','status','author_note','at','reason']);text(h.root_id,300);choice(h.status,['open','acknowledged','addressed','accepted_tradeoff','dismissed']);text(h.author_note,12000);text(h.reason,500);number(h.at);}}

                text(r.fingerprint, 1000);
                choice(r.mode, ['continuity', 'development', 'pacing', 'scene_help']);
                choice(r.category, ['contradiction', 'execution', 'reader_effect', 'taste', 'opportunity']);
                choice(r.confidence, ['tentative', 'supported']);
                choice(r.status, ['open', 'acknowledged', 'addressed', 'accepted_tradeoff', 'dismissed']);
                for (const k of ['title', 'assessment', 'recommendation', 'tradeoffs', 'author_note'])
                    text(r[k]);
                sources(r.sources);
                if (!Array.isArray(r.affected_scene_ids) || r.affected_scene_ids.length > 50)
                    bad('invalid affected scenes');
                for (const sid of r.affected_scene_ids as unknown[])
                    text(sid, 200);
                text(r.provider, 200);
                number(r.created_at);
            }
            if (key === 'entity_profiles') {
                text(r.preferred_name, 500);
                text(r.notes);
            }
        }
    }
    const p = object(w.preferences);
    // Keep portable timezone labels even when this host lacks that timezone. The
    // Progress view visibly falls back; it never rewrites saved timestamps.
    if(p.progress_timezone!==undefined)text(p.progress_timezone,100);
    if (p.recognize_chapter_headings !== undefined)
        bool(p.recognize_chapter_headings);
    if (p.pause_help !== undefined)
        bool(p.pause_help);
    if (p.assistant_enabled !== undefined)
        bool(p.assistant_enabled);
    if(p.authority_contract_version!==undefined&&p.authority_contract_version!==1)bad('unsupported assistant permission scope');
    choice(p.feedback, ['requested', 'chapter_end']);
    bool(p.preserve_fragments);
    bool(p.preserve_voice);
    text(p.custom_rules);
    choice(p.line_spacing, ['comfortable', 'spacious']);
    for (const k of ['target_words', 'daily_goal']) {
        number(p[k]);
        if (!Number.isSafeInteger(p[k]) || (p[k] as number) < 0 || (p[k] as number) > 10000000)
            bad('invalid word goal');
    }
    bool(w.onboarding_complete);
    return structuredClone(w) as unknown as AuthorWorkspace;
}
export function suggestRelatedScenes(state: ProjectState, sceneId: string, limit = 5): Scene[] {
    const subjects = new Set(state.facts.filter(f => f.scene_id === sceneId && !f.stale).map(f => f.subject_entity_id));
    const source = state.scenes.find(s => s.scene_id === sceneId);
    const words = new Set((source?.plain_text ?? '').toLowerCase().match(/\b[a-z]{5,}\b/g) ?? []);
    return sortedScenes(state).filter(s => s.scene_id !== sceneId && s.revision > 0).map(s => ({ s, score: state.facts.filter(f => f.scene_id === s.scene_id && !f.stale && subjects.has(f.subject_entity_id)).length * 10 +
            [...new Set((latestSummary(state, s) ?? s.title).toLowerCase().match(/\b[a-z]{5,}\b/g) ?? [])].filter(w => words.has(w)).length })).filter(x => x.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map(x => x.s);
}
/** Plain outline/JSON imports are proposals. No imported event is silently manuscript-established. */
export function parseOutline(text: string): StoryBeat[] {
    if (text.length > 250000)
        throw new Error('Use an outline below 250,000 characters.');
    let rows: Array<{
        title: string;
        description?: string;
        time_label?: string;
        chronology?: number | null;
    }>;
    if (text.trim().startsWith('[')) {
        const raw: unknown = JSON.parse(text);
        if (!Array.isArray(raw) || raw.length > 500)
            throw new Error('Expected an array of at most 500 beats.');
        rows = raw.map(x => { if (!x || typeof x !== 'object' || typeof x.title !== 'string')
            throw new Error('Every beat needs a title.'); return { title: x.title, description: typeof x.description === 'string' ? x.description : '', time_label: typeof x.time_label === 'string' ? x.time_label : '', chronology: typeof x.chronology === 'number' && Number.isFinite(x.chronology) ? x.chronology : null }; });
    }
    else
        rows = text.split(/\r?\n/).map(t => t.replace(/^\s*(?:[-*#]+|\d+[.)])\s*/, '').trim()).filter(Boolean).map(title => ({ title }));
    if (!rows.length || rows.length > 500)
        throw new Error('Add between 1 and 500 beats.');
    return rows.map(r => ({ id: id(), title: r.title.slice(0, 500), description: r.description ?? '', layer: 'plan', status: 'planned', scene_id: null, time_label: r.time_label ?? '', chronology: r.chronology ?? null, thread_id: null, importance: 'supporting', origin: 'author', accepted: true, sources: [], created_at: Date.now() }));
}
/** Immutable, bounded scope preview used by the author and model validator. */
export interface WorkspaceContext {
    /** Original fetched windows only; never full text reconstructed from a summary. */
    retrieved_segments?: import('./sourceRetrieval').PassageSegment[];
    complete_scene_ids?: string[];
    reference_tool_mode?:boolean;
    reference_scope?: import('./documentation').ReferenceSlice[];
    /** IDs provided as metadata, never model-supplied mutation authority. */
    documentation?: {
        note_targets?:Array<{id:string;name:string;kind:string}>;
        reference_ids: string[]; author_message_id: string | null;
        /** Application-captured records, never accepted as model-selected authority. */
        author_message?: ConversationMessage | null;
        reference_versions?: Array<{id:string;revision:number}>;
        reference_epoch?:number;reference_sections?:SuppliedReference[];
        record_ids: {cards:string[];threads:string[];beats:string[];links:string[]};
        fact_ids:string[]; entities:Array<{id:string;kind:string}>; thread_titles?:Array<{id:string;title:string;status?:StoryThread['status'];category?:StoryThread['category']}>;
    };
    project_id: string;
    workspace_revision: number;
    structure_revision: number;
    sources: Array<{
        scene_id: string;
        title: string;
        revision: number;
        content_hash: string;
        blocks: Array<{
            id: string;
            text: string;
        }>;
    }>;
}
export function captureWorkspaceContext(state: ProjectState, workspaceRevision: number, sceneIds: string[]): WorkspaceContext {
    if (sceneIds.length > 12 || new Set(sceneIds).size !== sceneIds.length)
        throw new Error('Choose at most 12 distinct scenes.');
    const sources = sceneIds.map(sceneId => { const s = state.scenes.find(x => x.scene_id === sceneId && !x.deleted); if (!s?.head_json || !s.content_hash)
        throw new Error('Save each selected scene before reviewing.'); const doc = parseDoc(s.head_json); if (!doc)
        throw new Error('Invalid scene document.'); return { scene_id: s.scene_id, title: s.title, revision: s.revision, content_hash: s.content_hash, blocks: blocksFromDoc(doc).map(b => ({ id: b.uid, text: b.text })) }; });
    if (sources.reduce((n, s) => n + s.blocks.reduce((m, b) => m + b.text.length, 0), 0) > 80000)
        throw new Error('Selected scenes exceed 80,000 UTF-16 units. Review a smaller group.');
    const w=validateWorkspace(state.workspace?.document ?? emptyWorkspace());
    return { project_id: state.project.project_id, workspace_revision: workspaceRevision, structure_revision: state.project.structure_revision, sources,
      documentation:{note_targets:w.documentation.cards.map(c=>({id:c.id,name:c.name,kind:c.kind})),reference_ids:referenceContext(w).map(r=>r.id),author_message_id:[...w.messages].reverse().find(m=>m.role==='author'&&!m.removed)?.id??null,
        author_message:structuredClone([...w.messages].reverse().find(m=>m.role==='author'&&!m.removed)??null),
        reference_versions:activeReferences(w).map(r=>({id:r.id,revision:r.revision})),reference_epoch:libraryFor(w.documentation.references,w.documentation.library).epoch,
        record_ids:{cards:w.documentation.cards.map(c=>c.id),threads:w.threads.map(t=>t.id),beats:w.beats.map(b=>b.id),links:w.links.map(l=>l.id)},
        thread_titles:w.threads.map(t=>({id:t.id,title:t.title,status:t.status,category:t.category})),fact_ids:state.facts.map(f=>f.fact_id),entities:state.entities.map(e=>({id:e.entity_id,kind:e.kind}))}};
}
/** Validate metadata references and exact immutable passages in the browser
 * adapter too. This does not certify the editorial interpretation of a quote. */
export function validateWorkspaceReferences(w: AuthorWorkspace, state: Pick<ProjectState, 'project' | 'scenes' | 'entities' | 'chapters' | 'facts'>, snapshots: import('./types').SceneSnapshot[]): void {
    validateDocumentationReferences(w.documentation,state,w.messages);
    for(const message of w.messages)checkConversationMessage(message,w,state.project.project_id);
    const sceneIds = new Set(state.scenes.map(s => s.scene_id)), entities = new Set(state.entities.map(e => e.entity_id)), threads = new Set(w.threads.map(t => t.id));
    const scene = (sid: string | null | undefined) => { if (sid && !sceneIds.has(sid))
        throw new Error('Workspace references an unknown scene.'); };
    for (const note of w.scene_notes)
        scene(note.scene_id);
    for (const profile of w.entity_profiles)
        if (!entities.has(profile.entity_id))
            throw new Error('Workspace references an unknown entity.');
    for(const run of w.review_runs)for(const source of run.sources){
      scene(source.scene_id);
      if(!snapshots.some(s=>s.scene_id===source.scene_id&&s.revision===source.revision&&s.content_hash===source.content_hash))throw new Error('Review history references an unavailable immutable scene revision.');
    }
    for(const run of w.mechanics_runs){scene(run.scene_id);if(!snapshots.some(s=>s.scene_id===run.scene_id&&s.revision===run.revision&&s.content_hash===run.content_hash))throw new Error('Mechanics review source is unavailable.');}
    for(const run of w.chapter_summaries)if(!state.chapters.some(c=>c.chapter_id===run.chapter_id))throw new Error('Chapter synthesis references an unknown chapter.');
    for(const run of w.chapter_summaries)for(const m of run.members){scene(m.scene_id);if(m.revision>0&&!snapshots.some(s=>s.scene_id===m.scene_id&&s.revision===m.revision&&s.content_hash===m.content_hash))throw new Error('Chapter synthesis source is unavailable.');}
    for (const record of [...w.beats, ...w.links, ...w.findings, {sources:writingRecordAnchors(w.mechanics_runs,w.chapter_summaries)}]) {
        if ('thread_id' in record && record.thread_id && !threads.has(record.thread_id))
            throw new Error('Workspace references an unknown narrative thread.');
        if ('scene_id' in record)
            scene(record.scene_id);
        if ('from_scene_id' in record) {
            scene(record.from_scene_id);
            scene(record.to_scene_id);
        }
        if ('affected_scene_ids' in record)
            record.affected_scene_ids.forEach(scene);
        for (const anchor of record.sources) {
            const snap = snapshots.find(s => s.scene_id === anchor.scene_id && s.revision === anchor.scene_revision);
            const block = snap ? blocksFromDoc(parseDoc(snap.head_json)!).find(b => b.uid === anchor.start_block_id) : undefined;
            if (anchor.project_id !== state.project.project_id || !snap || snap.content_hash !== anchor.source_content_hash || !block || anchor.start_block_id !== anchor.end_block_id || !anchor.exact_quote || anchor.end_utf16 > block.text.length || block.text.slice(anchor.start_utf16, anchor.end_utf16) !== anchor.exact_quote || !block.text.slice(0, anchor.start_utf16).endsWith(anchor.prefix) || !block.text.slice(anchor.end_utf16).startsWith(anchor.suffix))
                throw new Error('A workspace citation does not match its immutable source passage.');
        }
    }
}
