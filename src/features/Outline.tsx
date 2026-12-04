import { useMemo, useState } from 'react';
import type { ProjectState, Scene } from '../domain/types';
import type { AuthorWorkspace, SceneLabel, SceneNote } from '../domain/workspace';
import { latestSummary, SCENE_LABELS, SCENE_STATUSES, sceneNote } from '../domain/workspace';
import { wordCount } from '../domain/editorProjection';
import { saveSceneDetails } from '../domain/authorEdits';

interface Props {
  state: ProjectState;
  document: AuthorWorkspace;
  change: (f: (w: AuthorWorkspace) => void) => void;
  currentSceneId: string | null;
  /** True while the book's structure cannot be changed (a save or move is running). */
  disabled: boolean;
  onOpenScene: (id: string) => void;
  /** Move a scene to `index` among the other scenes of `chapterId`. */
  onPlaceScene: (sceneId: string, chapterId: string, index: number) => void;
  onClose: () => void;
}
const STATUS = new Map(SCENE_STATUSES);
const LABEL_NAME: Record<SceneLabel, string> = { red: 'Red', orange: 'Orange', yellow: 'Yellow', green: 'Green', blue: 'Blue', purple: 'Purple' };
type Layout = 'cards' | 'list';

/** View → Outline: the whole book as one card per scene. Each card carries the
 *  author's planning details; cards can be dragged (or moved with the arrow
 *  buttons) to reorder scenes. Nothing here changes any prose. */
export function Outline(p: Props) {
  const { state, document: w } = p;
  const [layout, setLayout] = useState<Layout>('cards');
  const [status, setStatus] = useState<'all' | SceneNote['status']>('all');
  const [pov, setPov] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState({ author_summary: '', pov: '', time_label: '', status: 'draft' as SceneNote['status'], label: '' as SceneLabel | '', target: '' });
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const chapters = state.chapters.filter(c => !c.deleted).sort((a, b) => a.order_index - b.order_index);
  const live = (chapterId: string) => state.scenes.filter(s => s.chapter_id === chapterId && !s.deleted).sort((a, b) => a.order_index - b.order_index);
  const all = chapters.flatMap(c => live(c.chapter_id));
  const povs = useMemo(() => [...new Set(w.scene_notes.map(n => n.pov.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [w.scene_notes]);
  const shown = (s: Scene) => { const n = sceneNote(w, s.scene_id); return (status === 'all' || n.status === status) && (!pov || n.pov.trim() === pov); };
  const filtered = status !== 'all' || !!pov;
  const words = (s: Scene) => wordCount(s.plain_text ?? '');
  const counts = SCENE_STATUSES.map(([key, label]) => [label, all.filter(s => sceneNote(w, s.scene_id).status === key).length] as const).filter(([, n]) => n > 0);

  const begin = (s: Scene) => {
    const n = sceneNote(w, s.scene_id);
    setDraft({ author_summary: n.author_summary, pov: n.pov, time_label: n.time_label, status: n.status, label: n.label ?? '', target: n.target_words ? String(n.target_words) : '' });
    setError(null); setEditing(s.scene_id);
  };
  const save = (sceneId: string) => {
    const target = draft.target.trim() ? Number(draft.target.replace(/[,\s]/g, '')) : null;
    if (target !== null && (!Number.isInteger(target) || target < 1 || target > 1_000_000)) { setError('A target length is a whole number of words.'); return; }
    p.change(d => saveSceneDetails(d, sceneId, { author_summary: draft.author_summary, pov: draft.pov, time_label: draft.time_label, status: draft.status, label: draft.label || null, target_words: target }));
    setEditing(null);
  };
  /** Put `sceneId` before `beforeId` in `chapterId` (or at its end). */
  const place = (sceneId: string, chapterId: string, beforeId: string | null) => {
    const others = live(chapterId).filter(s => s.scene_id !== sceneId);
    const index = beforeId === null ? others.length : others.findIndex(s => s.scene_id === beforeId);
    if (index < 0 || live(chapterId).findIndex(s => s.scene_id === sceneId) === index) return;
    p.onPlaceScene(sceneId, chapterId, index);
  };
  /** One step earlier or later in the book, crossing into the neighbouring chapter at an edge. */
  const step = (s: Scene, by: -1 | 1) => {
    const mine = live(s.chapter_id), at = mine.findIndex(x => x.scene_id === s.scene_id), ch = chapters.findIndex(c => c.chapter_id === s.chapter_id);
    if (by === -1) {
      if (at > 0) p.onPlaceScene(s.scene_id, s.chapter_id, at - 1);
      else if (ch > 0) p.onPlaceScene(s.scene_id, chapters[ch - 1].chapter_id, live(chapters[ch - 1].chapter_id).length);
    } else if (at < mine.length - 1) p.onPlaceScene(s.scene_id, s.chapter_id, at + 1);
    else if (ch < chapters.length - 1) p.onPlaceScene(s.scene_id, chapters[ch + 1].chapter_id, 0);
  };
  const canDrag = !p.disabled && !filtered && editing === null;
  const drop = (chapterId: string, beforeId: string | null) => (e: React.DragEvent) => { e.preventDefault(); e.stopPropagation(); const id = dragging; setDragging(null); setOver(null); if (id) place(id, chapterId, beforeId); };
  const allow = (key: string) => (e: React.DragEvent) => { if (!dragging) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'; if (over !== key) setOver(key); };

  const form = (s: Scene) => <form className="outline-form" aria-label={`Details for ${s.title}`} onSubmit={e => { e.preventDefault(); save(s.scene_id); }} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setEditing(null); } }}>
    <label>What happens<textarea autoFocus rows={3} maxLength={2000} value={draft.author_summary} onChange={e => setDraft({ ...draft, author_summary: e.target.value })} placeholder="Your own one or two lines" /></label>
    <div className="outline-form-row">
      <label>Status<select value={draft.status} onChange={e => setDraft({ ...draft, status: e.target.value as SceneNote['status'] })}>{SCENE_STATUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      <label>Point of view<input maxLength={200} list="outline-povs" value={draft.pov} onChange={e => setDraft({ ...draft, pov: e.target.value })} /></label>
      <label>When<input maxLength={200} value={draft.time_label} onChange={e => setDraft({ ...draft, time_label: e.target.value })} /></label>
      <label>Target words<input inputMode="numeric" maxLength={9} value={draft.target} onChange={e => setDraft({ ...draft, target: e.target.value })} /></label>
    </div>
    <div className="outline-colours" role="radiogroup" aria-label="Colour">
      <button type="button" role="radio" aria-checked={!draft.label} className="swatch none" onClick={() => setDraft({ ...draft, label: '' })}>None</button>
      {SCENE_LABELS.map(c => <button key={c} type="button" role="radio" aria-checked={draft.label === c} aria-label={LABEL_NAME[c]} title={LABEL_NAME[c]} className={`swatch label-${c}`} onClick={() => setDraft({ ...draft, label: c })} />)}
    </div>
    {error && <p className="error-text" role="alert">{error}</p>}
    <div className="button-row"><button type="submit" className="primary">Save</button><button type="button" onClick={() => setEditing(null)}>Cancel</button></div>
  </form>;

  const card = (s: Scene, chapterId: string) => {
    const n = sceneNote(w, s.scene_id), count = words(s), assistant = n.author_summary ? null : latestSummary(state, s);
    // A scene at the edge of its chapter can still move into the neighbouring chapter, even an empty one.
    const mine = live(chapterId), at = mine.findIndex(x => x.scene_id === s.scene_id), ch = chapters.findIndex(c => c.chapter_id === chapterId);
    const first = at === 0 && ch === 0, last = at === mine.length - 1 && ch === chapters.length - 1;
    return <li key={s.scene_id} className={`outline-card${n.label ? ` label-${n.label}` : ''}${s.scene_id === p.currentSceneId ? ' current' : ''}${over === s.scene_id ? ' drop-before' : ''}${dragging === s.scene_id ? ' dragging' : ''}`}
      draggable={canDrag} onDragStart={e => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', s.scene_id); setDragging(s.scene_id); }} onDragEnd={() => { setDragging(null); setOver(null); }}
      onDragOver={allow(s.scene_id)} onDrop={drop(chapterId, s.scene_id)}>
      <header>
        <button type="button" className="link-button outline-title" title="Open this scene to write" onClick={() => p.onOpenScene(s.scene_id)}>{s.title}</button>
        <span className={`tag status-${n.status}`}>{STATUS.get(n.status)}</span>
      </header>
      {editing === s.scene_id ? form(s) : <>
        <p className={`outline-synopsis${n.author_summary ? '' : ' muted'}`}>{n.author_summary || assistant || 'No synopsis yet.'}</p>
        {assistant && <p className="muted small">The assistant’s summary. Edit details to write your own.</p>}
        <p className="outline-meta muted">{[n.pov && `POV: ${n.pov}`, n.time_label, `${count.toLocaleString()}${n.target_words ? ` of ${n.target_words.toLocaleString()}` : ''} words`].filter(Boolean).join(' · ')}</p>
        {n.target_words ? <progress max={n.target_words} value={Math.min(count, n.target_words)} aria-label={`${s.title}: ${count} of ${n.target_words} words`} /> : null}
        <div className="outline-actions">
          <button type="button" className="link-button" aria-label={`Edit details of ${s.title}`} onClick={() => begin(s)}>Edit details</button>
          <span className="spacer" />
          <button type="button" className="quiet" disabled={p.disabled || filtered || first} aria-label={`Move ${s.title} earlier`} title="Move earlier" onClick={() => step(s, -1)}>↑</button>
          <button type="button" className="quiet" disabled={p.disabled || filtered || last} aria-label={`Move ${s.title} later`} title="Move later" onClick={() => step(s, 1)}>↓</button>
        </div>
      </>}
    </li>;
  };

  return <section className={`outline outline-${layout}`} aria-label="Outline">
    <header className="outline-head">
      <h2>Outline</h2>
      <div className="segmented" role="radiogroup" aria-label="Layout">
        <button type="button" role="radio" aria-checked={layout === 'cards'} onClick={() => setLayout('cards')}>Cards</button>
        <button type="button" role="radio" aria-checked={layout === 'list'} onClick={() => setLayout('list')}>List</button>
      </div>
      <select aria-label="Show scenes with status" value={status} onChange={e => setStatus(e.target.value as typeof status)}><option value="all">Any status</option>{SCENE_STATUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      <select aria-label="Show scenes from point of view" value={pov} onChange={e => setPov(e.target.value)} disabled={!povs.length}><option value="">Any point of view</option>{povs.map(x => <option key={x} value={x}>{x}</option>)}</select>
      <span className="spacer" />
      <button type="button" onClick={p.onClose}>Back to writing</button>
    </header>
    <datalist id="outline-povs">{povs.map(x => <option key={x} value={x} />)}</datalist>
    <p className="muted small" role="status">{all.length} {all.length === 1 ? 'scene' : 'scenes'}{counts.length ? `: ${counts.map(([l, n]) => `${n} ${l.toLowerCase()}`).join(', ')}` : ''}.{filtered ? ' Clear the filters to reorder scenes.' : ' Drag a card, or use its arrows, to move a scene.'}</p>
    <div className="outline-body">
      {chapters.map(c => { const scenes = live(c.chapter_id).filter(shown), total = live(c.chapter_id).reduce((n, s) => n + words(s), 0); return <section key={c.chapter_id} className="outline-chapter" aria-label={c.title}>
        <h3>{c.title}<span className="muted"> · {total.toLocaleString()} words</span></h3>
        <ul className={`outline-scenes${over === `end:${c.chapter_id}` ? ' drop-end' : ''}`} onDragOver={allow(`end:${c.chapter_id}`)} onDrop={drop(c.chapter_id, null)}>
          {scenes.map(s => card(s, c.chapter_id))}
          {scenes.length === 0 && <li className="outline-empty muted">{filtered ? 'No scenes here match the filters.' : 'No scenes yet. Drop one here.'}</li>}
        </ul>
      </section>; })}
    </div>
  </section>;
}
