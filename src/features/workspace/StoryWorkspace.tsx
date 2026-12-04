import {OpenQuestionsPanel} from './OpenQuestionsPanel';
import { cardReferenceStatus, recordContextIsCurrent } from '../../domain/referenceLibrary';
import type { Repository } from '../../adapters/repository';
import type { useFocusTimer } from '../../services/useFocusTimer';
import type { MechanicsRun } from '../../domain/writingTools';
import { WritingToolsPanel } from '../writing/WritingToolsPanel';
import type { WritingToolsController } from '../writing/WritingToolsPanel';
import { ProgressPanel } from '../writing/ProgressPanel';
import { useState } from 'react';
import type { EvidenceAnchor, ProjectState } from '../../domain/types';
import type { ReviewMode, WorkspaceMode } from '../../domain/workspace';
import type { useAuthorWorkspace } from '../../services/useAuthorWorkspace';
import { BookView } from './BookView';
import { TimelinePanel } from './TimelinePanel';
import { ThreadsPanel } from './ThreadsPanel';
import { ReviewPanel } from './ReviewPanel';
import { CommentsPanel } from './CommentsPanel';
import type { ProofPreferences } from '../../domain/proofPreferences';
export type WorkspaceTab = 'overview' | 'brief' | 'timeline' | 'threads' | 'questions' | 'review' | 'people' | 'preferences' | 'mechanics' | 'progress';
interface Props {
    /** Story: what is known about the book. Review: the Comments panel (story issues and AI-sounding wording), review requests and line edits. */
    area: 'story' | 'review';
    proofPreferences: ProofPreferences;
    wordingEnabled: boolean;
    onAllowWording: (text: string) => Promise<void>;
    onOpenPassage: (sceneId: string, focus: { blockId: string; start: number; end: number }) => void;
    /** The characters, places and facts view (story bible). */
    people: React.ReactNode;
    onReferenceAction:(kind:'replace'|'exclude'|'enable'|'purge',documentId:string,file?:File)=>Promise<void>;
    repo:Repository;
    instance:number;
    tools:WritingToolsController;
    connected:boolean;
    focusTimer:ReturnType<typeof useFocusTimer>;
    onApplyMechanics:(run:MechanicsRun,ids:string[])=>void;

    state: ProjectState;
    store: ReturnType<typeof useAuthorWorkspace>;
    currentSceneId: string | null;
    initialTab: WorkspaceTab;
    initialReview?: ReviewMode;
    remote: boolean;
    working: boolean;
    onCancel: () => void;
    onConfigure: () => void;
    onOpenScene: (id: string, showMechanics?:boolean) => void;
    onOpenSource: (source: EvidenceAnchor) => void;
    onRequest: (mode: WorkspaceMode, scenes: string[], instruction: string) => Promise<string>;
    onExport: (text: string) => void;
    onIndicate: (text:string) => void;
}
export function StoryWorkspace(props: Props) {
    const { state, store, currentSceneId } = props;
    const w: import('../../domain/workspace').AuthorWorkspace = store.document;
    // Older entry points (brief, profiles, preferences, line edits) land on their new home.
    const requested = ({ brief: 'overview', preferences: 'overview', mechanics: 'review' } as Partial<Record<WorkspaceTab, WorkspaceTab>>)[props.initialTab] ?? props.initialTab;
    const [tab, setTab] = useState<WorkspaceTab>(props.area === 'review' ? 'review' : requested === 'review' ? 'overview' : requested);
    const [reviewMode, setReviewMode] = useState<ReviewMode>(props.initialReview ?? 'development');
    const [reviewScenes, setReviewScenes] = useState<string[] | undefined>();
    const [reviewKey, setReviewKey] = useState(0);
    const review = (mode: ReviewMode, scenes: string[]) => { setReviewMode(mode); setReviewScenes(scenes); setReviewKey(x => x + 1); setTab('review'); };
    const exportNotes = () => {
        const lines = [`# ${state.project.name}: maintained notebook`, '', 'Story notes kept by the assistant and edited by you. Records marked as yours are never changed automatically. None of this edits the manuscript.', '', ...Object.entries(w.brief).filter(([key])=>key!=='open_questions').flatMap(([key, e]) => [`## ${key.replaceAll('_', ' ')}`, `${e.status} (${e.origin}; ${e.decision_source||recordContextIsCurrent(w,e)?'current source context':'historical reference context'})`, '', e.text, '']), '## Planned and observed beats', ...w.beats.map(b => `- [${b.layer}; ${b.status}; ${b.origin==='author'?'yours':'maintained by the assistant'}] ${b.title}: ${b.description}`), '', '## Threads', ...w.threads.filter(t=>t.category!=='open_question').map(t => `- ${t.title} (${t.importance}, ${t.status}): ${t.question}`), '', '## Editorial findings', ...w.findings.flatMap(f => [`### ${f.title}`, `${f.status} · ${f.category}`, '', f.assessment, '', f.recommendation, '', `Trade-offs: ${f.tradeoffs}`, `Author decision: ${f.author_note}`, ...f.sources.map(a => `Source ${state.scenes.find(s => s.scene_id === a.scene_id)?.title ?? a.scene_id}, r${a.scene_revision}: “${a.exact_quote}”`), ''])];
        lines.push('', '## Open questions / To resolve', w.brief.open_questions?.text??'', ...w.threads.filter(t=>t.category==='open_question').map(t=>`### ${t.title} (${t.status})\n${t.question}\n${t.notes}`));
        lines.push('', '## Maintained reference notes', ...w.documentation.cards.map(c=>`### ${c.name} (${c.certainty}; ${cardReferenceStatus(w,c)})\n${c.text}`), '', '## Notebook update history', ...w.documentation.history.map(h=>`${new Date(h.at).toISOString()} · ${h.target}: ${h.reason}`));
        lines.push('', '## Retained review-run history', ...w.review_runs.flatMap(run=>[`### ${run.mode}: ${run.outcome}`,`${new Date(run.created_at).toISOString()} · ${run.provider}`,run.instruction,run.assessment,...run.sources.map(s=>`Read in full: ${s.scene_id}, revision ${s.revision}, hash ${s.content_hash}`),'']));
        lines.push('', '## Saved chapter synopses', ...w.chapter_summaries.flatMap(run=>[`### ${run.chapter_id} (${run.provider})`,run.synopsis,...run.sources.map(a=>`Source ${a.scene_id} r${a.scene_revision}: ${a.exact_quote}`),'']), '', '## Mechanics decisions', ...w.mechanics_runs.flatMap(run=>run.issues.map(i=>`${i.status}: ${i.source.exact_quote} -> ${i.replacement} (${i.explanation})`)));
        props.onExport(lines.join('\n'));
    };
    return <section className="notes-panel" aria-label={props.area === 'review' ? 'Comments' : 'Story notes'}>
    <header className="notes-head"><span role="status" className={store.error ? 'error-text small' : 'muted small'}>{store.error ? 'Notes not saved' : store.saving ? 'Saving notes…' : store.dirty ? 'Unsaved' : 'Notes saved'}</span><span className="spacer"/><button type="button" className="quiet small" onClick={exportNotes}>Export notes</button></header>
    {props.area === 'story' && <nav className="workspace-tabs" aria-label="Story notes sections">{(['overview', 'people', 'timeline', 'questions', 'threads', 'progress'] as const).map(t => <button type="button" key={t} aria-current={tab === t ? 'page' : undefined} onClick={() => setTab(t)}>{({ overview: 'Book', people: 'People & places', timeline: 'Timeline', questions:'Open questions', threads: 'Threads', progress: 'Progress' } as const)[t]}</button>)}</nav>}
    {store.recoveryError&&<div className="banner" role="alert">{store.recoveryError}</div>}
    {store.error && <div className="banner" role="alert">Your notes remain in this window but are not saved: {store.error}<button type="button" onClick={() => void store.flush()}>Retry saving</button></div>}
    {props.working && <div className="banner" role="status">Your assistant is reading… Your writing is unchanged.<button type="button" className="quiet" onClick={props.onCancel}>Stop</button></div>}
    <div className="workspace-content"><fieldset className="workspace-fields" disabled={store.sourceBusy}>
    {tab === 'people' && props.people}
    {tab==='progress'&&<ProgressPanel repo={props.repo} instance={props.instance} document={w} change={store.change} timer={props.focusTimer} refreshKey={state.project.updated_at}/>}
    {tab === 'timeline' && <TimelinePanel state={state} document={w} change={store.change} onIndicate={props.onIndicate} onOpenScene={props.onOpenScene} onOpenSource={props.onOpenSource}/>}
    {tab === 'questions' && <OpenQuestionsPanel document={w} change={store.change} onIndicate={props.onIndicate}/>}
    {tab === 'threads' && <ThreadsPanel state={state} document={w} change={store.change} onIndicate={props.onIndicate} currentSceneId={currentSceneId} onOpenScene={props.onOpenScene} onOpenSource={props.onOpenSource}/>}
    {tab === 'review' && <><h2>Comments</h2>
      <CommentsPanel state={state} document={w} change={store.change} currentSceneId={currentSceneId} proofPreferences={props.proofPreferences} wordingEnabled={props.wordingEnabled}
        onAllowWording={props.onAllowWording} onOpenSource={props.onOpenSource} onOpenScene={id => props.onOpenScene(id)} onOpenPassage={props.onOpenPassage} />
      <ReviewPanel key={reviewKey} state={state} document={w} change={store.change} currentSceneId={currentSceneId} remote={props.remote} working={props.working} initialMode={reviewMode} initialScenes={reviewScenes} onConfigure={props.onConfigure} onRequest={props.onRequest} onOpenScene={props.onOpenScene} onOpenSource={props.onOpenSource}/>
      <details className="review-request"><summary>Line edits (the assistant’s proofreading)</summary><WritingToolsPanel state={state} document={w} change={store.change} tools={props.tools} connected={props.connected} currentSceneId={currentSceneId} onConfigure={props.onConfigure} onSource={props.onOpenSource} onApply={props.onApplyMechanics} onOpenScene={id=>props.onOpenScene(id,true)}/></details></>}
    {tab === 'overview' && <BookView change={store.change} onReferenceAction={props.onReferenceAction} referenceBusy={store.sourceBusy} state={state} document={w} onIndicate={props.onIndicate} tools={props.tools} connected={props.connected} onConfigure={props.onConfigure} onOpenScene={id => props.onOpenScene(id)} onOpenSource={props.onOpenSource} onReviewChapter={ids => review('development', ids)}/>}
    </fieldset></div>
  </section>;
}
