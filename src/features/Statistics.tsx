import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectState } from '../domain/types';
import type { CommentScope } from '../domain/comments';
import { proseStats } from '../domain/proseStats';
import type { Tally } from '../domain/proseStats';

interface Props {
  state: ProjectState;
  currentSceneId: string | null;
  /** Open a scene with this stretch selected. */
  onOpenPassage: (sceneId: string, focus: { blockId: string; start: number; end: number }) => void;
  onClose: () => void;
}
type Reach = 'book' | 'chapter' | 'scene';

/** Tools → Statistics…: what the prose looks like in numbers. Local, from saved
 *  scenes. A description to read your own habits by, not a score. */
export function Statistics(p: Props) {
  const [reach, setReach] = useState<Reach>('book');
  const card = useRef<HTMLElement | null>(null);
  useEffect(() => { card.current?.focus(); }, []);
  const current = p.state.scenes.find(s => s.scene_id === p.currentSceneId && !s.deleted);
  const scope: CommentScope = reach === 'scene' && current ? { kind: 'scene', scene_id: current.scene_id } : reach === 'chapter' && current ? { kind: 'chapter', chapter_id: current.chapter_id } : { kind: 'book' };
  const signature = p.state.scenes.map(s => `${s.scene_id}:${s.revision}:${s.deleted ? 1 : 0}:${s.chapter_id}`).join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stats = useMemo(() => proseStats(p.state, scope), [signature, JSON.stringify(scope)]);
  const most = Math.max(1, ...stats.spread.map(b => b.count));
  const sceneTitle = (id: string) => p.state.scenes.find(s => s.scene_id === id)?.title ?? 'Scene';
  const list = (title: string, items: Tally[], empty: string, note?: string) => <section aria-label={title}>
    <h3>{title}</h3>{note && <p className="muted small">{note}</p>}
    {items.length ? <ul className="stat-chips">{items.map(t => <li key={t.text}><span>{t.text}</span><span className="muted">{t.count.toLocaleString()}</span></li>)}</ul> : <p className="muted">{empty}</p>}
  </section>;

  return <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) p.onClose(); }}>
    <section ref={card} tabIndex={-1} className="overlay-card snapshots-dialog" role="dialog" aria-modal="true" aria-label="Statistics"
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); p.onClose(); } }}>
      <header className="overlay-header"><h2>Statistics</h2>
        <select aria-label="Which part of the book" value={reach} onChange={e => setReach(e.target.value as Reach)}><option value="book">Whole book</option><option value="chapter" disabled={!current}>This chapter</option><option value="scene" disabled={!current}>This scene</option></select>
        <button type="button" onClick={p.onClose}>Done</button></header>
      <div className="snapshots-body statistics">
        {stats.words === 0 ? <p className="empty-state">There is no saved text here yet.</p> : <>
          <dl className="stat-figures">
            <div><dt>Words</dt><dd>{stats.words.toLocaleString()}</dd></div>
            <div><dt>Sentences</dt><dd>{stats.sentences.toLocaleString()}</dd></div>
            <div><dt>Words per sentence</dt><dd>{stats.average} <span className="muted">(middle value {stats.median})</span></dd></div>
            <div><dt>In dialogue</dt><dd>{Math.round(stats.dialogue * 100)}%</dd></div>
            <div><dt>Paragraphs</dt><dd>{stats.paragraphs.toLocaleString()}</dd></div>
            <div><dt>Words ending in -ly</dt><dd>{stats.adverbTotal.toLocaleString()} <span className="muted">({(stats.adverbTotal / stats.words * 1000).toFixed(1)} per 1,000 words)</span></dd></div>
          </dl>
          <section aria-label="Sentence lengths">
            <h3>Sentence lengths</h3>
            <table className="stat-bars"><tbody>{stats.spread.map(b => <tr key={b.label}><th scope="row">{b.label} words</th><td><span className="bar" style={{ width: `${Math.round(b.count / most * 100)}%` }} /></td><td>{b.count.toLocaleString()}</td></tr>)}</tbody></table>
            <p className="muted small">A mix of lengths usually reads better than a run of the same.</p>
          </section>
          <section aria-label="Longest sentences">
            <h3>Longest sentences</h3>
            <ul className="stat-sentences">{stats.longest.map(s => <li key={`${s.scene_id}:${s.block_id}:${s.from}`}>
              <button type="button" className="comment-passage" title="Go to this sentence" onClick={() => { p.onOpenPassage(s.scene_id, { blockId: s.block_id, start: s.from, end: s.to }); p.onClose(); }}>
                <span className="muted">{s.words} words · {sceneTitle(s.scene_id)}</span><span className="comment-quote">{s.text.length > 220 ? `${s.text.slice(0, 220)}…` : s.text}</span></button></li>)}</ul>
          </section>
          {list('Words you use most', stats.repeated, 'No word is used three times or more.', 'Common words such as “the” and “said” are left out.')}
          {list('Repeated phrases', stats.phrases, 'No three-word phrase is repeated three times.')}
          {list('Words ending in -ly', stats.adverbs, 'None used twice.')}
          {list('Words worth a second look', stats.filters, 'None found.', 'Words that can pad a line or hold the reader at a distance (“just”, “seemed”, “felt”). Often right; worth checking when they cluster.')}
          {list('How paragraphs begin', stats.openers, 'No opening word is used three times.')}
          <p className="muted small">Counted on this computer from saved scenes; nothing was sent anywhere. Dialogue is text inside quotation marks.</p>
        </>}
      </div>
    </section>
  </div>;
}
