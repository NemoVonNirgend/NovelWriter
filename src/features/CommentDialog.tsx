import { useEffect, useRef, useState } from 'react';

/** Insert → Comment…: a note to yourself about the selected words. */
export function CommentDialog({ quote, onSave, onClose }: { quote: string; onSave: (text: string, kind: 'comment' | 'fix') => void; onClose: () => void }) {
  const [text, setText] = useState('');
  const [fix, setFix] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => { box.current?.focus(); }, []);
  const save = () => { try { onSave(text, fix ? 'fix' : 'comment'); } catch (e) { setError(e instanceof Error ? e.message : 'The comment could not be added.'); } };
  return <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <form className="overlay-card customize-ui" role="dialog" aria-modal="true" aria-label="Add a comment" onSubmit={e => { e.preventDefault(); save(); }}
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); } }}>
      <header className="overlay-header"><h2>Add a comment</h2></header>
      <blockquote className="comment-target">{quote}</blockquote>
      <label className="record-label">Your note<textarea ref={box} rows={3} maxLength={12000} value={text} onChange={e => setText(e.target.value)} placeholder={fix ? 'Optional: what needs fixing' : 'What do you want to remember about this?'} /></label>
      <label className="check"><input type="checkbox" checked={fix} onChange={e => setFix(e.target.checked)} />Mark as “fix later”</label>
      <p className="muted">Comments are yours. They are kept with the book, shown under Comments, and never exported with the manuscript or sent to an AI.</p>
      {error && <p className="error-text" role="alert">{error}</p>}
      <footer className="customize-footer"><button type="button" className="quiet" onClick={onClose}>Cancel</button><button type="submit" className="primary" disabled={!fix && !text.trim()}>Add comment</button></footer>
    </form>
  </div>;
}
