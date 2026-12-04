import { useEffect, useRef } from 'react';

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = MAC ? '⌘' : 'Ctrl';

const SHORTCUTS: ReadonlyArray<[keys: string[], what: string]> = [
  [[`${MOD}+B`], 'Bold'],
  [[`${MOD}+I`], 'Italic'],
  [[`${MOD}+Z`], 'Undo'],
  [MAC ? ['⌘+Shift+Z'] : ['Ctrl+Y', 'Ctrl+Shift+Z'], 'Redo'],
  [[`${MOD}+Shift+E`], 'Centre the paragraph (again to undo)'],
  [[`${MOD}+Shift+R`, `${MOD}+Shift+L`], 'Align right / back to the left'],
  [[`${MOD}+F`], 'Find in this scene'],
  [[MAC ? '⌘+Option+F' : 'Ctrl+H'], 'Find and replace in this scene'],
  [['Enter', 'Shift+Enter'], 'Next / previous match while finding'],
  [['Shift+Enter'], 'Line break inside a paragraph (while writing)'],
  [['F7', 'Shift+F7'], 'Next / previous proofreading comment'],
  [[`${MOD}+Alt+Enter`], 'Start a chapter at the heading under the cursor (preview first)'],
  [['--'], 'Em dash, when smart punctuation is on'],
  [['...'], 'Ellipsis, when smart punctuation is on'],
  [['Backspace'], 'Right after an automatic change: put back what you typed'],
  [['Escape'], 'Close a menu, card, search bar or dialog'],
];

/** View → Keyboard shortcuts…: a plain reference list. */
export function KeyboardShortcuts({ onClose }: { onClose: () => void }) {
  const card = useRef<HTMLElement | null>(null);
  useEffect(() => { const previous = document.activeElement as HTMLElement | null; card.current?.focus(); return () => previous?.focus?.(); }, []);
  return <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <section ref={card} tabIndex={-1} className="overlay-card customize-ui" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts"
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
      <header className="overlay-header"><h2>Keyboard shortcuts</h2></header>
      <dl className="shortcut-list">
        {SHORTCUTS.map(([keys, what]) => <div key={what} style={{ display: 'contents' }}>
          <dt>{keys.map((k, i) => <span key={k}>{i > 0 && ' or '}<kbd>{k}</kbd></span>)}</dt><dd>{what}</dd>
        </div>)}
      </dl>
      <footer className="customize-footer"><span /><button type="button" className="primary" onClick={onClose}>Done</button></footer>
    </section>
  </div>;
}
