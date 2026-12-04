import { recordContextIsCurrent } from '../../domain/referenceLibrary';
import { useRef, useState } from 'react';
import type { AuthorWorkspace, StoryBeat } from '../../domain/workspace';
import { sortedScenes, sourceIsCurrent } from '../../domain/workspace';
import type { EvidenceAnchor, ProjectState } from '../../domain/types';
import { adoptObservedBeat, removeBeat, saveBeat } from '../../domain/authorEdits';
import { SceneSelect, SourceButtons } from './common';
import { applyBeatSheet, BEAT_SHEETS } from '../../domain/beatSheets';
import { Mine, RecordActions, RecordForm, Suggestions } from './RecordEditing';
import type { Change, Field } from './RecordEditing';

interface Props { state: ProjectState; document: AuthorWorkspace; change: Change; onOpenScene: (id: string) => void; onOpenSource: (a: EvidenceAnchor) => void; onIndicate: (text: string) => void }

type BeatKey = 'title' | 'description' | 'time_label' | 'layer';
const BEAT_FIELDS: ReadonlyArray<Field<BeatKey>> = [
  { key: 'title', label: 'What happens', required: true },
  { key: 'description', label: 'Details', kind: 'area' },
  { key: 'time_label', label: 'When, in the story (optional)' },
  { key: 'layer', label: 'Kind', kind: 'choice', options: [['plan', 'Planned, not written yet'], ['manuscript', 'Already in the manuscript']] },
];

/** Reading order and story chronology of events. Events found by the assistant
 *  and events the author adds or edits sit together; the author's stay as written. */
export function TimelinePanel({ state, document: w, change, onOpenScene, onOpenSource, onIndicate }: Props) {
  const [order, setOrder] = useState<'reading' | 'chronology'>('reading');
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [scene, setScene] = useState<string | null>(null);
  const adopted = useRef<string | null>(null);
  const [sheet, setSheet] = useState('');
  const [added, setAdded] = useState<string | null>(null);
  const chosen = BEAT_SHEETS.find(s => s.id === sheet);
  const useSheet = () => { if (!chosen) return; let n = 0; change(d => { n = applyBeatSheet(d, chosen.id); }); setAdded(n ? `Added ${n} planned ${n === 1 ? 'event' : 'events'} from “${chosen.name}”. Rewrite, move or delete any of them.` : `Every step of “${chosen.name}” is already in your storyboard.`); setSheet(''); };
  const scenes = sortedScenes(state), indices = new Map(scenes.map((s, i) => [s.scene_id, i]));
  const generated = state.summaries.filter(s => !s.stale && scenes.some(sc => sc.scene_id === s.scene_id && sc.revision === s.input_revision)).flatMap(s => (s.beats ?? []).map(b => ({ id: b.id, title: b.description.slice(0, 100), description: b.description, scene_id: s.scene_id, chronology: null as number | null, time_label: '', layer: 'manuscript', sources: b.sources, generated: true, origin: 'assistant', reference_epoch: undefined as number | undefined })));
  const recorded = w.beats.map(b => ({ ...b, generated: false }));
  const items = [...recorded, ...generated.filter(b => !recorded.some(r => r.id === b.id || (r.scene_id === b.scene_id && r.description === b.description)))].sort((a, b) => order === 'chronology' ? (a.chronology ?? Infinity) - (b.chronology ?? Infinity) : (indices.get(a.scene_id ?? '') ?? Infinity) - (indices.get(b.scene_id ?? '') ?? Infinity));
  const save = (id?: string) => (v: Record<BeatKey, string>) => { change(d => { saveBeat(d, { title: v.title, description: v.description, time_label: v.time_label, layer: v.layer as StoryBeat['layer'], scene_id: scene }, id); }); setEditing(null); };
  const begin = (id: string | 'new', sceneId: string | null) => { setScene(sceneId); setEditing(id); };
  const form = (label: string, initial: Record<BeatKey, string>, id?: string) => <div key={id ?? 'new'} className="story-card">
    <RecordForm label={label} fields={BEAT_FIELDS} initial={initial} saveLabel={id ? 'Save' : 'Add event'} onSave={save(id)} onCancel={() => setEditing(null)} />
    <label className="muted">Scene it belongs to<SceneSelect state={state} value={scene} onChange={setScene} empty="No particular scene" /></label>
  </div>;

  return <><h2>Storyboard & timeline</h2>
    <p className="muted">What happens, in reading order or in story time. The assistant adds events as it reads; you can add your own, including ones you have only planned.</p>
    <div className="button-row"><button type="button" aria-pressed={order === 'reading'} onClick={() => setOrder('reading')}>Reading order</button><button type="button" aria-pressed={order === 'chronology'} onClick={() => setOrder('chronology')}>Story chronology</button><button type="button" onClick={() => begin('new', null)}>Add an event</button><button type="button" className="quiet" onClick={() => onIndicate('I want to explain the outline or chronology: ')}>Discuss the outline</button></div>
    <div className="beat-sheet-picker" role="group" aria-label="Start from an outline">
      <select aria-label="Starting outline" value={sheet} onChange={e => { setSheet(e.target.value); setAdded(null); }}><option value="">Start from an outline…</option>{BEAT_SHEETS.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
      {chosen && <><span className="muted">{chosen.summary} Adds {chosen.steps.length} planned events; nothing you have is changed.</span><button type="button" onClick={useSheet}>Add these events</button></>}
    </div>
    {added && <p role="status">{added}</p>}
    {editing === 'new' && form('New event', { title: '', description: '', time_label: '', layer: 'plan' })}
    {!items.length && editing !== 'new' && <p className="empty-state">Events appear here as the assistant reads your scenes. You can also add your own.</p>}
    {items.map((b, index) => !b.generated && editing === b.id
      ? form(`Edit event ${b.title}`, { title: b.title, description: b.description, time_label: b.time_label, layer: b.layer }, b.id)
      : <article className="story-card" key={`${b.generated ? 'extracted' : 'recorded'}:${b.id}:${index}`}><h3>{b.title}</h3>
        <span className="tag">{b.layer === 'plan' ? 'Planned' : 'In the manuscript'}</span>{b.origin === 'author' && <Mine />}
        {(!recordContextIsCurrent(w, b) || b.sources.some(a => !sourceIsCurrent(a, state))) && <span className="tag stale">The source has changed since</span>}
        <p>{b.description}</p><p className="muted">{b.time_label || 'Story time not set'}{b.chronology !== null ? ` · order ${b.chronology}` : ''}</p>
        {b.scene_id && <button type="button" className="link-button" onClick={() => onOpenScene(b.scene_id!)}>{state.scenes.find(s => s.scene_id === b.scene_id)?.title ?? 'Scene'}</button>}
        <SourceButtons sources={b.sources} state={state} onOpen={onOpenSource} />
        {!b.generated && <><Suggestions document={w} target={`beat:${b.id}`} change={change} />
          <RecordActions name={`event ${b.title}`} onEdit={() => begin(b.id, b.scene_id)} onRemove={() => change(d => removeBeat(d, b.id))} /></>}
        {b.generated && <RecordActions name={`event ${b.title}`} editLabel="Make this mine and edit" onEdit={() => {
          // An observed event becomes a recorded one the author owns, keeping its evidence.
          change(d => { adopted.current = adoptObservedBeat(d, b); });
          if (adopted.current) begin(adopted.current, b.scene_id);
        }} />}
        <button type="button" className="link-button" onClick={() => onIndicate(`About the ${b.layer === 'plan' ? 'planned' : 'observed'} event "${b.title}" [${b.generated ? 'observed_event' : 'beat'}:${b.id}]${b.scene_id ? ` in scene ${b.scene_id}` : ''}: `)}>Clarify in chat</button>
      </article>)}</>;
}
