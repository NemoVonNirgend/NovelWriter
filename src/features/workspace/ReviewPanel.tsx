import { ReviewContextTools, ReviewHistory } from './ReviewContextTools';
import { chooseReviewPack, rankReviewScenes } from '../../domain/reviewRetrieval';
import { useState } from 'react';
import type { AuthorWorkspace, EditorialFinding, ReviewMode } from '../../domain/workspace';
import { sortedScenes, sourceIsCurrent } from '../../domain/workspace';
import type { EvidenceAnchor, ProjectState } from '../../domain/types';
import { SourceButtons } from './common';
interface Props {
    state: ProjectState;
    document: AuthorWorkspace;
    change: (f: (w: AuthorWorkspace) => void) => void;
    currentSceneId: string | null;
    remote: boolean;
    working: boolean;
    initialMode?: ReviewMode;
    initialScenes?: string[];
    onRequest: (mode: ReviewMode, sceneIds: string[], instruction: string) => Promise<string>;
    onConfigure: () => void;
    onOpenSource: (a: EvidenceAnchor) => void;
    onOpenScene: (id: string) => void;
}
const labels: Record<ReviewMode, string> = { continuity: 'Continuity & character knowledge', development: 'Setup, development & consequences', pacing: 'Payoffs, revelations & aftermath', scene_help: 'Help me work through this scene' };
const KIND: Record<string, string> = { contradiction: 'Continuity', execution: 'Craft', reader_effect: 'How it may read', taste: 'Taste', opportunity: 'Opportunity' };
const SETTLED: Record<string, string> = { acknowledged: 'accepted; your writing is unchanged', addressed: 'addressed', accepted_tradeoff: 'kept on purpose', dismissed: 'dismissed' };

/** One note from the assistant about the story, with the author's decision on it. */
export function FindingCard({ finding: f, state, change, onOpenSource, onOpenScene }: { finding: EditorialFinding; state: ProjectState; change: (f: (w: AuthorWorkspace) => void) => void; onOpenSource: (a: EvidenceAnchor) => void; onOpenScene: (id: string) => void }) {
    const decide = (status: EditorialFinding['status']) => change(d => { d.findings.find(x => x.id === f.id)!.status = status; });
    const stale = f.sources.some(a => !sourceIsCurrent(a, state));
    return <article className={`finding-card status-${f.status}`}>
      <div className="finding-meta"><span className="tag">{KIND[f.category] ?? f.category}</span>{f.confidence === 'tentative' && <span className="tag">a hunch</span>}{f.status !== 'open' && <span className="tag ok">{SETTLED[f.status]}</span>}{stale && <span className="tag stale">the scene has changed since</span>}</div>
      <h3>{f.title}</h3><p>{f.assessment}</p>
      <p className="finding-try"><strong>Try:</strong> {f.recommendation}</p>
      {f.tradeoffs && <p className="muted"><strong>Trade-off:</strong> {f.tradeoffs}</p>}
      <SourceButtons sources={f.sources} state={state} onOpen={onOpenSource} />
      {!!f.recheck_history?.length && <details className="recheck-history"><summary>Why this was raised again</summary>{f.recheck_history.map((entry, i) => <p key={`${entry.root_id}:${i}`}><strong>{entry.reason}.</strong> Previously {entry.status.replaceAll('_', ' ')}{entry.author_note ? `: ${entry.author_note}` : '.'} <span className="muted">Your earlier decision is kept here. Your writing was not changed.</span></p>)}</details>}
      <div className="button-row">
        {f.status === 'acknowledged' && <><span className="muted">Accepted. Your writing was not changed.</span><button type="button" onClick={() => decide('addressed')}>I have addressed it</button></>}
        {f.status === 'open' ? <><button type="button" onClick={() => decide('acknowledged')}>Accept concern</button><button type="button" className="quiet" onClick={() => decide('accepted_tradeoff')}>Keep it — it’s intentional</button><button type="button" className="quiet" onClick={() => decide('dismissed')}>Reject concern</button></> : <button type="button" className="quiet" onClick={() => decide('open')}>Reopen</button>}
        {f.affected_scene_ids.slice(0, 3).map(sid => <button key={sid} type="button" className="link-button" onClick={() => onOpenScene(sid)}>Go to {state.scenes.find(s => s.scene_id === sid)?.title ?? 'scene'}</button>)}
      </div>
      <label className="finding-note">Your thoughts<textarea rows={1} maxLength={12000} value={f.author_note} placeholder="Optional — the assistant reads this next time" onChange={e => { const note = e.target.value; change(d => { d.findings.find(x => x.id === f.id)!.author_note = note; }); }} /></label>
    </article>;
}

/** Ask the assistant for a specific review of chosen scenes. Its notes arrive as comments. */
export function ReviewPanel(props: Props) {
    const { state, document: w, currentSceneId, remote, working } = props;
    const [mode, setMode] = useState<ReviewMode>(props.initialMode ?? 'development');
    const [selected, setSelected] = useState<string[]>(props.initialScenes ?? (currentSceneId ? [currentSceneId] : []));
    const [instruction, setInstruction] = useState(''), [message, setMessage] = useState<string | null>(null), [error, setError] = useState<string | null>(null);
    const scenes = sortedScenes(state).filter(s => s.revision > 0 && s.content_hash);
    const currentIds = new Set(scenes.map(s => s.scene_id));
    const valid = selected.filter(s => currentIds.has(s));
    const chars = scenes.filter(s => valid.includes(s.scene_id)).reduce((n, s) => n + (s.plain_text?.length ?? 0), 0);
    const review = async () => { setError(null); try {
        setMessage(await props.onRequest(mode, valid, instruction));
    }
    catch (e) {
        setError(e instanceof Error ? e.message : 'Editorial request failed.');
    } };
    return <>
    <details className="review-request" open={!!message || !!error}>
      <summary>Ask for a specific review</summary>
      <label>Focus<select value={mode} onChange={e => { setMode(e.target.value as ReviewMode); setMessage(null); }}>{Object.entries(labels).map(([k, v]) => <option value={k} key={k}>{v}</option>)}</select></label>
      <label>What are you trying to achieve?<textarea rows={2} maxLength={3000} value={instruction} onChange={e => setInstruction(e.target.value)} placeholder="I want the reconciliation to feel earned. Which earlier scenes could support it?"/></label>
      <details><summary>Scenes to read ({valid.length} of up to 12)</summary><div className="scene-picker">{scenes.map(s => <label key={s.scene_id}><input type="checkbox" checked={valid.includes(s.scene_id)} disabled={!valid.includes(s.scene_id) && valid.length >= 12} onChange={e => setSelected(e.target.checked ? [...valid, s.scene_id] : valid.filter(id => id !== s.scene_id))}/>{state.chapters.find(c => c.chapter_id === s.chapter_id)?.title} / {s.title}</label>)}</div><div className="button-row"><button type="button" className="quiet" onClick={() => setSelected(currentSceneId ? [currentSceneId] : [])}>Just this scene</button><button type="button" className="quiet" disabled={!currentSceneId} onClick={() => setSelected(chooseReviewPack(rankReviewScenes(state,w,currentSceneId,instruction,mode),valid).sceneIds)}>Add related scenes</button></div>
        <ReviewContextTools state={state} workspace={w} focusId={currentSceneId} mode={mode} selected={valid} query={instruction} onSelect={setSelected}/></details>
      <p className="muted small">Sends the selected scenes in full, plus short summaries of the rest of the book and your notes.</p>
      {remote ? <button type="button" className="primary" disabled={working || !valid.length || chars > 80000} onClick={() => void review()}>Get this review</button> : <p className="muted">Turn the assistant on for this book to ask for reviews. <button type="button" className="link-button" onClick={props.onConfigure}>Settings</button></p>}
      {chars > 80000 && <p role="alert">That’s too much to read at once — choose fewer scenes.</p>}{error && <p role="alert">{error}</p>}{message && <article className="editor-response"><p>{message}</p></article>}
      <details><summary>Past reviews</summary><ReviewHistory state={state} workspace={w} onSelect={(m,ids,text)=>{setMode(m);setSelected(ids);setInstruction(text);}}/></details>
    </details>
  </>;
}
