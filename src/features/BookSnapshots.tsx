import { useEffect, useRef, useState } from 'react';
import type { ProjectState } from '../domain/types';
import type { AuthorWorkspace } from '../domain/workspace';
import { compareWithSnapshot, diffText, removeBookSnapshot, renameBookSnapshot, snapshotWords } from '../domain/bookSnapshots';
import type { BookSnapshot, DiffPart, SceneComparison } from '../domain/bookSnapshots';
import { wordCount } from '../domain/editorProjection';

interface Props {
  state: ProjectState;
  document: AuthorWorkspace;
  change: (f: (w: AuthorWorkspace) => void) => void;
  busy: boolean;
  /** Saves any unsaved typing first, then records the book under this name. */
  onTake: (name: string) => Promise<void>;
  /** The text of one scene at one saved revision. */
  readRevision: (sceneId: string, revision: number) => Promise<string>;
  /** Put a scene back to a revision (adds a new revision; History can undo it). */
  onRestoreScene: (sceneId: string, revision: number) => Promise<void>;
  onClose: () => void;
}
const LABEL: Record<SceneComparison['change'], string> = { same: 'Unchanged', changed: 'Changed', moved: 'Moved', added: 'New since', removed: 'Removed since' };
const when = (at: number) => new Date(at).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const signed = (n: number) => n === 0 ? '0' : `${n > 0 ? '+' : '−'}${Math.abs(n).toLocaleString()}`;

/** Book → Snapshots…: name the book as it stands, and later see exactly what
 *  has changed since, scene by scene. */
export function BookSnapshots(p: Props) {
  const snapshots = [...(p.document.documentation.book_snapshots ?? [])].sort((a, b) => b.created_at - a.created_at);
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [diff, setDiff] = useState<{ scene: SceneComparison; parts: DiffPart[][] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const card = useRef<HTMLElement | null>(null);
  useEffect(() => { card.current?.focus(); }, []);
  const snapshot: BookSnapshot | undefined = snapshots.find(s => s.id === selected);
  const rows = snapshot ? compareWithSnapshot(snapshot, p.state) : [];
  const nowWords = p.state.scenes.filter(s => !s.deleted && p.state.chapters.some(c => c.chapter_id === s.chapter_id && !c.deleted)).reduce((n, s) => n + wordCount(s.plain_text ?? ''), 0);
  const act = async (fn: () => Promise<void>) => { setError(null); setWorking(true); try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : 'That did not work. Nothing was changed.'); } finally { setWorking(false); } };
  const take = () => act(async () => { await p.onTake(name.trim() || `Snapshot, ${when(Date.now())}`); setName(''); });
  const show = (scene: SceneComparison) => act(async () => {
    const then = scene.then_revision ? await p.readRevision(scene.scene_id, scene.then_revision) : '';
    const now = p.state.scenes.find(s => s.scene_id === scene.scene_id && !s.deleted)?.plain_text ?? '';
    setDiff({ scene, parts: diffText(then, now) });
  });
  const off = p.busy || working;

  return <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) p.onClose(); }}>
    <section ref={card} tabIndex={-1} className="overlay-card snapshots-dialog" role="dialog" aria-modal="true" aria-label="Snapshots"
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (diff) setDiff(null); else p.onClose(); } }}>
      <header className="overlay-header"><h2>{diff ? `${diff.scene.title}: then and now` : 'Snapshots'}</h2><button type="button" onClick={() => diff ? setDiff(null) : p.onClose()}>{diff ? 'Back to the list' : 'Done'}</button></header>
      {error && <p className="error-text" role="alert">{error}</p>}

      {diff ? <div className="snapshot-diff" aria-label="What changed in this scene">
        <p className="muted">Compared with “{snapshot?.name}”. <del>Removed since</del> · <ins>added since</ins>.</p>
        <div className="diff-text">{diff.parts.map((para, i) => <p key={i}>{para.map((part, j) => part.op === 'same' ? <span key={j}>{part.text}</span> : part.op === 'del' ? <del key={j}>{part.text}</del> : <ins key={j}>{part.text}</ins>)}</p>)}</div>
        {diff.scene.then_revision !== null && diff.scene.then_revision > 0 && diff.scene.change !== 'removed' && diff.scene.text_changed && <div className="button-row">
          {confirm === diff.scene.scene_id
            ? <><span className="muted">Put this scene back as it was in the snapshot? Today’s version stays in its History.</span><button type="button" disabled={off} onClick={() => act(async () => { await p.onRestoreScene(diff.scene.scene_id, diff.scene.then_revision!); setConfirm(null); setDiff(null); })}>Yes, restore this scene</button><button type="button" className="quiet" onClick={() => setConfirm(null)}>Keep today’s</button></>
            : <button type="button" disabled={off} onClick={() => setConfirm(diff.scene.scene_id)}>Restore this scene to the snapshot…</button>}
        </div>}
        {diff.scene.change === 'removed' && <p className="muted">This scene has been deleted since. Bring it back from Settings → This book → Deleted scenes.</p>}
      </div> : <div className="snapshots-body">
        <p className="muted">A snapshot names the book as it stands now, so you can see later exactly what changed. It copies nothing: the book already keeps every saved version of every scene.</p>
        <form className="button-row" onSubmit={e => { e.preventDefault(); void take(); }}>
          <input type="text" aria-label="Name for the new snapshot" placeholder="Name, e.g. First draft finished" maxLength={200} value={name} onChange={e => setName(e.target.value)} />
          <button type="submit" className="primary" disabled={off}>Take a snapshot</button>
        </form>
        {!snapshots.length && <p className="empty-state">No snapshots yet. Take one before a big revision.</p>}
        <ul className="snapshot-list" aria-label="Snapshots of this book">{snapshots.map(s => <li key={s.id} className={s.id === selected ? 'selected' : ''}>
          <button type="button" className="snapshot-pick" aria-pressed={s.id === selected} onClick={() => setSelected(s.id === selected ? null : s.id)}>
            <strong>{s.name}</strong><span className="muted">{when(s.created_at)} · {snapshotWords(s).toLocaleString()} words</span></button>
          <button type="button" className="link-button" aria-label={`Rename snapshot ${s.name}`} onClick={() => { const next = name.trim(); if (!next) { setError('Type the new name in the box above, then choose Rename.'); return; } p.change(d => renameBookSnapshot(d, s.id, next)); setName(''); setError(null); }}>Rename</button>
          {confirm === s.id
            ? <><button type="button" className="link-button danger" onClick={() => { p.change(d => removeBookSnapshot(d, s.id)); setConfirm(null); if (selected === s.id) setSelected(null); }}>Yes, delete</button><button type="button" className="link-button" onClick={() => setConfirm(null)}>Keep</button></>
            : <button type="button" className="link-button" aria-label={`Delete snapshot ${s.name}`} onClick={() => setConfirm(s.id)}>Delete</button>}
        </li>)}</ul>
        {snapshot && <section aria-label={`Changes since ${snapshot.name}`}>
          <h3>Since “{snapshot.name}”</h3>
          <p role="status">{rows.filter(r => r.change !== 'same').length} of {rows.length} scenes differ. The book is {signed(nowWords - snapshotWords(snapshot))} words ({snapshotWords(snapshot).toLocaleString()} then, {nowWords.toLocaleString()} now).</p>
          <table className="count-table snapshot-table"><thead><tr><th scope="col">Scene</th><th scope="col">Since then</th><th scope="col">Words</th><th scope="col"></th></tr></thead>
            <tbody>{rows.map(r => <tr key={r.scene_id} className={`change-${r.change}`}>
              <th scope="row">{r.title}<span className="muted"> · {r.chapter}</span></th>
              <td>{LABEL[r.change]}</td>
              <td>{r.change === 'same' ? r.words_now.toLocaleString() : `${r.words_then.toLocaleString()} → ${r.words_now.toLocaleString()} (${signed(r.words_now - r.words_then)})`}</td>
              <td>{r.text_changed && <button type="button" className="link-button" disabled={off} aria-label={`See what changed in ${r.title}`} onClick={() => void show(r)}>See changes</button>}</td>
            </tr>)}</tbody></table>
        </section>}
      </div>}
    </section>
  </div>;
}
