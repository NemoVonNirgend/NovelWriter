import { useEffect, useRef } from 'react';

export interface CountSet { label: string; words: number; characters: number }
const WORDS_PER_PAGE = 250;   // standard manuscript page
const WORDS_PER_MINUTE = 250; // comfortable silent reading

const minutes = (words: number) => { const m = Math.round(words / WORDS_PER_MINUTE); return m < 1 ? 'under a minute' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };

/** Tools → Word count…: the selection, scene, chapter and book side by side. */
export function WordCountDialog({ counts, onClose }: { counts: CountSet[]; onClose: () => void }) {
  const card = useRef<HTMLElement | null>(null);
  useEffect(() => { card.current?.focus(); }, []);
  return <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <section ref={card} tabIndex={-1} className="overlay-card customize-ui" role="dialog" aria-modal="true" aria-label="Word count"
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
      <header className="overlay-header"><h2>Word count</h2></header>
      <table className="count-table">
        <thead><tr><th scope="col"></th><th scope="col">Words</th><th scope="col">Characters</th><th scope="col">Pages</th><th scope="col">Reading time</th></tr></thead>
        <tbody>{counts.map(c => <tr key={c.label}><th scope="row">{c.label}</th><td>{c.words.toLocaleString()}</td><td>{c.characters.toLocaleString()}</td><td>{Math.max(c.words ? 1 : 0, Math.round(c.words / WORDS_PER_PAGE)).toLocaleString()}</td><td>{c.words ? minutes(c.words) : '—'}</td></tr>)}</tbody>
      </table>
      <p className="muted">Pages are estimated at {WORDS_PER_PAGE} words each, the usual manuscript figure. The scene count includes what you have typed but not yet saved; chapter and book use saved text.</p>
      <footer className="customize-footer"><span /><button type="button" className="primary" onClick={onClose}>Done</button></footer>
    </section>
  </div>;
}
