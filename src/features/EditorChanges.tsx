import { useEffect, useRef, useState } from 'react';
import type { ProjectState } from '../domain/types';
import { parseTrackedDocx, planEditorChanges } from '../domain/editorChanges';
import type { AcceptedChanges, EditorChange, EditorChangePlan } from '../domain/editorChanges';

interface Props {
  state: ProjectState;
  busy: boolean;
  /** Applies what was ticked. Resolves with a sentence saying what happened. */
  onApply: (plan: EditorChangePlan, accepted: AcceptedChanges, keepComments: boolean) => Promise<string>;
  onClose: () => void;
}
const selectable = (c: EditorChange): string[] => c.kind === 'edit' ? c.hunks.map(h => h.id) : c.kind === 'insert' ? [c.id] : [];

/** Book → Import editor's changes…: review a Word file your editor marked up
 *  with Track Changes, and choose which changes to take. */
export function EditorChanges(p: Props) {
  const [plan, setPlan] = useState<EditorChangePlan | null>(null);
  const [fileName, setFileName] = useState('');
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [keepComments, setKeepComments] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const card = useRef<HTMLElement | null>(null);
  useEffect(() => { card.current?.focus(); }, []);

  const read = async (file: File) => {
    setError(null); setDone(null); setPlan(null); setWorking(true);
    try {
      if (file.size > 32 * 1024 * 1024) throw new Error('That file is too large to be a manuscript export.');
      const next = planEditorChanges(await parseTrackedDocx(new Uint8Array(await file.arrayBuffer())), p.state);
      setPlan(next); setFileName(file.name);
      setAccepted(new Set(next.scenes.flatMap(s => s.changes.flatMap(selectable)))); // everything ticked to begin with
    } catch (e) { setError(e instanceof Error ? e.message : 'The file could not be read.'); } finally { setWorking(false); }
  };
  const toggle = (ids: string[], on: boolean) => setAccepted(old => { const next = new Set(old); for (const id of ids) if (on) next.add(id); else next.delete(id); return next; });
  const apply = async () => {
    if (!plan) return;
    setError(null); setWorking(true);
    const inserts = new Set(plan.scenes.flatMap(s => s.changes.filter(c => c.kind === 'insert').map(c => c.id)).filter(id => accepted.has(id)));
    try { setDone(await p.onApply(plan, { hunks: accepted, inserts }, keepComments)); setPlan(null); }
    catch (e) { setError(e instanceof Error ? e.message : 'The changes could not be applied. Nothing was changed.'); } finally { setWorking(false); }
  };
  const total = plan ? plan.scenes.flatMap(s => s.changes.flatMap(selectable)).length : 0;
  const comments = plan ? plan.scenes.reduce((n, s) => n + s.changes.reduce((m, c) => m + (c.kind === 'conflict' ? 0 : c.comments.length), 0), 0) : 0;
  const off = p.busy || working;

  const render = (c: EditorChange) => {
    const notes = c.comments.map((text, i) => <p key={i} className="editor-note"><strong>Editor:</strong> {text}</p>);
    if (c.kind === 'edit') {
      let at = 0; const parts: React.ReactNode[] = [];
      for (const h of c.hunks) {
        parts.push(<span key={`${h.id}:t`}>{c.original.slice(at, h.from)}</span>);
        parts.push(<label key={h.id} className={`hunk${accepted.has(h.id) ? ' on' : ''}`} title={accepted.has(h.id) ? 'This change will be made' : 'This change will be left out'}>
          <input type="checkbox" checked={accepted.has(h.id)} aria-label={`${h.removed ? `Replace “${h.removed}”` : 'Insert'}${h.inserted ? ` ${h.removed ? 'with' : ''} “${h.inserted}”` : h.removed ? ' with nothing' : ''}`} onChange={e => toggle([h.id], e.target.checked)} />
          {h.removed && <del>{h.removed}</del>}{h.inserted && <ins>{h.inserted}</ins>}</label>);
        at = h.to;
      }
      parts.push(<span key="end">{c.original.slice(at)}</span>);
      return <li key={c.id} className="editor-change"><p className="diff-text">{parts}</p>{notes}</li>;
    }
    if (c.kind === 'insert') return <li key={c.id} className="editor-change"><label className={`hunk block${accepted.has(c.id) ? ' on' : ''}`}><input type="checkbox" checked={accepted.has(c.id)} aria-label={`Add the paragraph “${c.text.slice(0, 60)}”`} onChange={e => toggle([c.id], e.target.checked)} /><span className="muted">New paragraph: </span><ins>{c.text}</ins></label>{notes}</li>;
    if (c.kind === 'note') return <li key={c.id} className="editor-change"><p className="diff-text muted">{c.original.slice(0, 160)}{c.original.length > 160 ? '…' : ''}</p>{notes}</li>;
    return <li key={c.id} className="editor-change conflict"><p><span className="tag stale">Could not be matched</span> This paragraph reads differently in the book now, so nothing will be changed here. The editor’s version:</p><p className="diff-text">{c.revised}</p>{notes}</li>;
  };

  return <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget && !plan) p.onClose(); }}>
    <section ref={card} tabIndex={-1} className="overlay-card snapshots-dialog" role="dialog" aria-modal="true" aria-label="Editor’s changes"
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); p.onClose(); } }}>
      <header className="overlay-header"><h2>Editor’s changes</h2><button type="button" onClick={p.onClose}>{plan ? 'Cancel' : 'Done'}</button></header>
      <div className="snapshots-body">
        {!plan && <>
          <p>Bring back a Word file your editor marked up with Track Changes. It must be a file this app exported (Book → Word, EPUB or print…), so each change can be matched to its paragraph. You choose which changes to take; nothing is changed until you say so.</p>
          <label className="attach file-pick">Choose the editor’s Word file…<input type="file" accept=".docx" disabled={off} onChange={e => { const f = e.target.files?.[0]; if (f) void read(f); e.target.value = ''; }} /></label>
          {working && <p role="status">Reading the file…</p>}
          {done && <p role="status">{done}</p>}
        </>}
        {error && <p className="error-text" role="alert">{error}</p>}
        {plan && <>
          <p role="status">{fileName}: {total} {total === 1 ? 'change' : 'changes'} in {plan.scenes.filter(s => s.changes.some(c => selectable(c).length)).length} {plan.scenes.length === 1 ? 'scene' : 'scenes'}{plan.authors.length ? `, by ${plan.authors.join(', ')}` : ''}. {accepted.size} ticked.</p>
          {plan.notices.map(n => <p key={n} className="muted">{n}</p>)}
          {total === 0 && plan.counts.conflicts === 0 && plan.counts.notes === 0 && <p className="empty-state">This file contains no tracked changes or comments.</p>}
          <div className="button-row">
            <button type="button" className="quiet" disabled={!total} onClick={() => toggle(plan.scenes.flatMap(s => s.changes.flatMap(selectable)), true)}>Tick all</button>
            <button type="button" className="quiet" disabled={!total} onClick={() => setAccepted(new Set())}>Untick all</button>
          </div>
          {plan.scenes.map(s => <section key={s.scene_id} aria-label={`Changes in ${s.title}`}>
            <h3>{s.title}<span className="muted"> · {s.chapter}</span></h3>
            <ul className="editor-changes">{s.changes.map(render)}</ul>
          </section>)}
        </>}
      </div>
      {plan && <footer className="customize-footer">
        {comments > 0 ? <label className="check"><input type="checkbox" checked={keepComments} onChange={e => setKeepComments(e.target.checked)} />Keep the editor’s {comments} {comments === 1 ? 'comment' : 'comments'} as my comments</label> : <span />}
        <button type="button" className="primary" disabled={off || (accepted.size === 0 && !(keepComments && comments > 0))} onClick={() => void apply()}>Apply {accepted.size} ticked {accepted.size === 1 ? 'change' : 'changes'}</button>
      </footer>}
    </section>
  </div>;
}
