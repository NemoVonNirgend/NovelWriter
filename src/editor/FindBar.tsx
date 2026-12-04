import { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { endFind, findState, replaceAll, replaceCurrent, revealCurrent, setFind, stepFind } from './findReplace';

/** The find / replace strip above the page. Works on the open scene only; the
 *  sidebar search covers the whole book. */
export function FindBar({ editor, editable, withReplace, focusToken, onClose }: {
  editor: Editor; editable: boolean; withReplace: boolean;
  /** Changes each time the author presses the shortcut again, to refocus the box. */
  focusToken: number; onClose: () => void;
}) {
  const [query, setQuery] = useState(() => {
    // Start from the selected word or phrase, like any word processor.
    const { from, to } = editor.state.selection;
    const selected = from === to ? '' : editor.state.doc.textBetween(from, to, '\n');
    return selected && !selected.includes('\n') && selected.length <= 200 ? selected : '';
  });
  const [replacement, setReplacement] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [showReplace, setShowReplace] = useState(withReplace);
  const [notice, setNotice] = useState<string | null>(null);
  const [, redraw] = useState(0);
  const input = useRef<HTMLInputElement | null>(null);

  useEffect(() => { if (withReplace) setShowReplace(true); input.current?.focus(); input.current?.select(); }, [focusToken, withReplace]);
  useEffect(() => { setFind(editor, { query, caseSensitive, wholeWord }); revealCurrent(editor); setNotice(null); }, [editor, query, caseSensitive, wholeWord]);
  // The count follows typing in the page and Undo.
  useEffect(() => { const update = () => redraw(n => n + 1); editor.on('transaction', update); return () => { editor.off('transaction', update); }; }, [editor]);
  useEffect(() => () => { if (!editor.isDestroyed) setFind(editor, { query: '', caseSensitive: false, wholeWord: false }); }, [editor]);

  const found = findState(editor);
  const total = found.matches.length;
  const close = () => { endFind(editor); onClose(); };
  const count = !query ? '' : total ? `${found.current + 1} of ${total}` : 'No matches';

  return <div className="find-bar" role="search" aria-label="Find in this scene"
    onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }}>
    <div className="find-row">
      <input ref={input} type="text" aria-label="Find in this scene" placeholder="Find in this scene" value={query} maxLength={500} spellCheck={false}
        onChange={e => setQuery(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); stepFind(editor, e.shiftKey ? -1 : 1); } }} />
      <span className="find-count" role="status" aria-live="polite">{count}</span>
      <button type="button" disabled={!total} aria-label="Previous match" title="Previous match (Shift+Enter)" onClick={() => stepFind(editor, -1)}>↑</button>
      <button type="button" disabled={!total} aria-label="Next match" title="Next match (Enter)" onClick={() => stepFind(editor, 1)}>↓</button>
      <label className="find-option" title="Match upper and lower case exactly"><input type="checkbox" checked={caseSensitive} onChange={e => setCaseSensitive(e.target.checked)} />Match case</label>
      <label className="find-option" title="Only whole words, not parts of longer words"><input type="checkbox" checked={wholeWord} onChange={e => setWholeWord(e.target.checked)} />Whole words</label>
      <button type="button" aria-expanded={showReplace} onClick={() => setShowReplace(v => !v)}>Replace…</button>
      <span className="spacer" />
      <button type="button" className="quiet" aria-label="Close find" title="Close (Escape)" onClick={close}>×</button>
    </div>
    {showReplace && <div className="find-row">
      <input type="text" aria-label="Replace with" placeholder="Replace with" value={replacement} maxLength={500} spellCheck={false}
        onChange={e => setReplacement(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (replaceCurrent(editor, replacement)) setNotice(null); } }} />
      <button type="button" disabled={!total || !editable} onClick={() => { replaceCurrent(editor, replacement); setNotice(null); }}>Replace</button>
      <button type="button" disabled={!total || !editable} onClick={() => { const n = replaceAll(editor, replacement); setNotice(n ? `Replaced ${n} in this scene. Undo puts them all back.` : null); }}>Replace all</button>
      {notice && <span className="muted" role="status">{notice}</span>}
    </div>}
  </div>;
}
