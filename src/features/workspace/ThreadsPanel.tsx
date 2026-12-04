import { recordContextIsCurrent } from '../../domain/referenceLibrary';
import { useState } from 'react';
import type { AuthorWorkspace, LinkKind, StoryThread } from '../../domain/workspace';
import { sortedScenes, sourceIsCurrent } from '../../domain/workspace';
import type { EvidenceAnchor, ProjectState } from '../../domain/types';
import { authorOwns } from '../../domain/documentation';
import { removeThread, saveThread } from '../../domain/authorEdits';
import { SceneSelect, SourceButtons } from './common';
import { Mine, RecordActions, RecordForm, Suggestions } from './RecordEditing';
import type { Change, Field } from './RecordEditing';

interface Props { state: ProjectState; document: AuthorWorkspace; change: Change; currentSceneId: string | null; onOpenScene: (id: string) => void; onOpenSource: (a: EvidenceAnchor) => void; onIndicate: (text: string) => void }
const labels: Record<LinkKind, string> = { causal: 'Makes possible', emotional: 'Builds the relationship', setup_payoff: 'Sets up / pays off', knowledge: 'Enables knowledge', thematic: 'Echoes or challenges', reframes: 'Reinterprets', converges: 'Converges with' };

type ThreadKey = 'title' | 'question' | 'notes' | 'importance' | 'status';
const THREAD_FIELDS: ReadonlyArray<Field<ThreadKey>> = [
  { key: 'title', label: 'Title', required: true },
  { key: 'question', label: 'The open question', kind: 'area' },
  { key: 'notes', label: 'Notes', kind: 'area' },
  { key: 'importance', label: 'Importance', kind: 'choice', options: [['central', 'Central'], ['supporting', 'Supporting'], ['minor', 'Minor']] },
  { key: 'status', label: 'Status', kind: 'choice', options: [['open', 'Open'], ['resolved', 'Resolved'], ['deliberately_open', 'Deliberately left open']] },
];
const blank: Record<ThreadKey, string> = { title: '', question: '', notes: '', importance: 'supporting', status: 'open' };
const valuesOf = (t: StoryThread): Record<ThreadKey, string> => ({ title: t.title, question: t.question, notes: t.notes, importance: t.importance, status: t.status });

export function ThreadsPanel({ state, document: w, change, currentSceneId, onOpenScene, onOpenSource, onIndicate }: Props) {
  const [inspected, setInspected] = useState<string | null>(currentSceneId);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const scenes = sortedScenes(state), name = (id: string) => state.scenes.find(s => s.scene_id === id)?.title ?? 'Removed scene';
  const current = w.links.filter(l => recordContextIsCurrent(w, l) && l.sources.every(a => sourceIsCurrent(a, state))), before = current.filter(l => l.to_scene_id === inspected), after = current.filter(l => l.from_scene_id === inspected);
  const downstream = new Set<string>(); let frontier = inspected ? [inspected] : [];
  for (let depth = 0; depth < 3; depth++) { const next: string[] = []; for (const sid of frontier) for (const l of current.filter(l => l.from_scene_id === sid && l.kind !== 'thematic')) if (l.to_scene_id !== inspected && !downstream.has(l.to_scene_id)) { downstream.add(l.to_scene_id); next.push(l.to_scene_id); } frontier = next; }
  const save = (id?: string) => (v: Record<ThreadKey, string>) => { change(d => { saveThread(d, { title: v.title, question: v.question, notes: v.notes, importance: v.importance as StoryThread['importance'], status: v.status as StoryThread['status'] }, id); }); setEditing(null); };

  return <><h2>Threads and connections</h2>
    <p className="muted">Questions the story has raised and how scenes connect. The assistant keeps these up to date; anything you add or edit is yours and stays as you wrote it.</p>
    <div className="button-row"><button type="button" onClick={() => setEditing('new')}>Add a thread</button><button type="button" className="quiet" onClick={() => onIndicate('I want to explain a story thread or connection: ')}>Discuss a thread</button></div>
    {editing === 'new' && <RecordForm label="New thread" fields={THREAD_FIELDS} initial={blank} saveLabel="Add thread" onSave={save()} onCancel={() => setEditing(null)} />}
    <div className="card-grid">{w.threads.filter(t=>t.category!=='open_question').map(t => editing === t.id
      ? <RecordForm key={t.id} label={`Edit thread ${t.title}`} fields={THREAD_FIELDS} initial={valuesOf(t)} onSave={save(t.id)} onCancel={() => setEditing(null)} />
      : <article className="story-card" key={t.id}><h3>{t.title}</h3>
        <span className="tag">{!recordContextIsCurrent(w, t) && 'From an earlier version of your references · '}{t.importance} · {t.status.replaceAll('_', ' ')}</span>{authorOwns(w, `thread:${t.id}`) && <Mine />}
        <p>{t.question}</p><p>{t.notes}</p>
        <Suggestions document={w} target={`thread:${t.id}`} change={change} />
        <RecordActions name={`thread ${t.title}`} onEdit={() => setEditing(t.id)} onRemove={() => change(d => removeThread(d, t.id))} />
        <button type="button" className="link-button" onClick={() => onIndicate(`About thread "${t.title}" [thread:${t.id}]: `)}>Clarify in chat</button>
      </article>)}</div>
    <details className="impact-panel"><summary>If a scene changes, what else may be affected?</summary><label>Scene<SceneSelect state={state} value={inspected} onChange={setInspected} /></label>
      <div className="timeline-columns"><div><h4>Earlier support</h4>{before.map(l => <p key={l.id}><button type="button" className="link-button" onClick={() => onOpenScene(l.from_scene_id)}>{name(l.from_scene_id)}</button>: {l.explanation}</p>)}</div><div><h4>Possible consequences</h4>{after.map(l => <p key={l.id}><button type="button" className="link-button" onClick={() => onOpenScene(l.to_scene_id)}>{name(l.to_scene_id)}</button>: {l.explanation}</p>)}</div></div>
      <p>Within three recorded non-thematic links: {[...downstream].map(id => <button type="button" key={id} className="link-button" onClick={() => onOpenScene(id)}>{name(id)}</button>)}</p><p className="muted">Candidates for review, not proof of causation. {scenes.length} scenes in this manuscript.</p></details>
    {w.links.map(l => <article className="story-card" key={l.id}><h3>{name(l.from_scene_id)} → {name(l.to_scene_id)}</h3><span className="tag">{labels[l.kind]}</span>{l.sources.some(a => !sourceIsCurrent(a, state)) && <span className="tag stale">From an earlier draft</span>}<p>{l.explanation}</p><SourceButtons sources={l.sources} state={state} onOpen={onOpenSource} />
      <Suggestions document={w} target={`link:${l.id}`} change={change} />
      <button type="button" className="link-button" onClick={() => onIndicate(`About the connection from "${name(l.from_scene_id)}" to "${name(l.to_scene_id)}" [link:${l.id}]: `)}>Clarify in chat</button></article>)}</>;
}
