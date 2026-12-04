import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { plainDocJson } from '../editor/blockFormat';
import type { MouseEvent as ReactMouseEvent } from 'react';
import type { Editor } from '@tiptap/react';
import { Fragment } from '@tiptap/pm/model';
import { closeHistory } from '@tiptap/pm/history';
import { TextSelection } from '@tiptap/pm/state';
import { checkReplacement, checkSelection, compareTexts } from '../domain/selectionRevision';
import type { RevisionIntent } from '../domain/selectionRevision';
import { captureParagraphs, buildParagraphRevision, splitRevision } from '../domain/paragraphRevision';
import type { ParagraphCapture } from '../domain/paragraphRevision';
import { createFixtureRevisionProvider, requestRevisions } from '../services/revisionProvider';
import type { RevisionProvider } from '../services/revisionProvider';
const fixture = createFixtureRevisionProvider();
type Option = { label: string; text: string; note: string };
export interface SelectionActions {
  /** Bring the passage into the chat so the author can talk about it. */
  onDiscuss?: (quote: string) => void;
  /** Ask the assistant what it knows about the passage and flag inconsistencies. */
  onValidate?: (quote: string) => void;
  /** Ask for other words for a selected word or short phrase, given its sentence. */
  onSynonyms?: (word: string, sentence: string) => void;
}
const MAX_QUOTE = 2400;
/** A floating toolbar over selected text, and the revision card it opens.
 *  Nothing is sent until the author picks an action. */
export function SelectionAssist({ editor, sessionKey, provider = fixture, onDiscuss, onValidate, onSynonyms }: { editor: Editor; sessionKey: string; provider?: RevisionProvider } & SelectionActions) {
  const [capture, setCapture] = useState<ParagraphCapture | null>(null);
  const [intent, setIntent] = useState<RevisionIntent>('clarify');
  const [instruction, setInstruction] = useState('');
  const [options, setOptions] = useState<Option[]>([]);
  const [manual, setManual] = useState('');
  const fieldId = useId();
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [, rerender] = useState(0);
  const active = useRef<{ id: string; controller: AbortController } | null>(null);
  const openButton = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);
  const autoRun = useRef(false);
  const [place, setPlace] = useState<{ top: number; left: number; below: number } | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [panelAt, setPanelAt] = useState<{ top: number; left: number }>({ top: 120, left: 24 });
  useEffect(() => {
    const update = () => rerender(n => n + 1);
    editor.on('transaction', update);
    return () => { editor.off('transaction', update); active.current?.controller.abort(); active.current = null; };
  }, [editor, sessionKey]);
  useEffect(() => { if (capture) heading.current?.focus(); }, [capture]);
  const cancel = () => { active.current?.controller.abort(); active.current = null; setPending(false); };
  const open = (run = false) => {
    autoRun.current = run;
    if (place) setPanelAt({ top: place.below, left: Math.max(8, place.left - 40) });
    cancel(); setMessage(null); setOptions([]);
    const { doc, selection } = editor.state;
    const { from, to } = selection;
    if (!editor.isEditable || editor.view.composing) { setMessage('Finish the pending operation or composition first.'); return; }
    try {
      const next = captureParagraphs(plainDocJson(doc), sessionKey, from, to);
      setCapture(next); setManual(next.original); setInstruction('');
    } catch (e) { setMessage(e instanceof Error ? e.message : 'Could not capture selection.'); }
  };
  const close = () => { cancel(); setCapture(null); setOptions([]); setMessage(null); editor.commands.focus(); };
  const selectedText = () => { const { from, to } = editor.state.selection; return editor.state.doc.textBetween(from, to, '\n\n').trim(); };
  const share = (fn?: (quote: string) => void) => {
    const text = selectedText(); if (!fn || !text) return;
    if (text.length > MAX_QUOTE) { setMessage(`Select less text (up to ${MAX_QUOTE.toLocaleString()} characters).`); return; }
    fn(text);
  };
  /** One to three words on one line: something a thesaurus can answer. */
  const wordChoice = (): { word: string; sentence: string } | null => {
    const { from, to, $from } = editor.state.selection, word = editor.state.doc.textBetween(from, to, '\n').trim();
    if (!word || word.length > 60 || /\n/.test(word) || word.split(/\s+/).length > 3 || !/\p{L}/u.test(word) || !$from.sameParent(editor.state.selection.$to)) return null;
    const block = $from.parent.textBetween(0, $from.parent.content.size, '', ' '), at = $from.parentOffset;
    // The sentence around the word, so the suggestions fit how it is used.
    const before = block.slice(0, at), start = Math.max(before.lastIndexOf('. '), before.lastIndexOf('? '), before.lastIndexOf('! ')) + 1;
    const rest = block.slice(at), stop = rest.search(/[.?!](\s|$)/);
    return { word, sentence: block.slice(start, stop === -1 ? block.length : at + stop + 1).trim().slice(0, 600) };
  };
  const selectionKey = useCallback(() => { const { from, to } = editor.state.selection; return `${from}:${to}`; }, [editor]);
  // Keep the toolbar over the selection, inside the editor pane.
  const measure = useCallback(() => {
    const { selection } = editor.state; const pane = editor.view.dom.closest('.editor-pane') as HTMLElement | null;
    if (selection.empty || !pane || editor.isDestroyed) { setPlace(null); setDismissed(null); return; }
    try {
      const a = editor.view.coordsAtPos(selection.from), b = editor.view.coordsAtPos(selection.to), box = pane.getBoundingClientRect();
      setPlace({ top: Math.max(4, a.top - box.top - 40), left: Math.max(8, Math.min(box.width - 360, a.left - box.left)), below: b.bottom - box.top + 8 });
    } catch { setPlace(null); }
  }, [editor]);
  useLayoutEffect(() => {
    measure();
    const scroller = editor.view.dom.closest('.editor-content');
    scroller?.addEventListener('scroll', measure, { passive: true }); window.addEventListener('resize', measure);
    const refocus = () => setDismissed(null);
    editor.on('selectionUpdate', measure); editor.on('focus', refocus);
    return () => { scroller?.removeEventListener('scroll', measure); window.removeEventListener('resize', measure); editor.off('selectionUpdate', measure); editor.off('focus', refocus); };
  }, [editor, measure]);
  const validity = capture ? checkSelection(capture, { sessionKey, documentJson: JSON.stringify(editor.getJSON()), editable: editor.isEditable }) : null;
  useEffect(() => {
    cancel(); setOptions([]); setMessage(null);
    // A new provider cannot relabel proposals produced by a previous one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);
  useEffect(() => { if (validity) cancel(); }, [validity]);
  useEffect(() => { if (capture && autoRun.current) { autoRun.current = false; void suggest(); } });
  const suggest = async () => {
    if (!capture || validity) return;
    cancel(); const request = { id: crypto.randomUUID(), controller: new AbortController() }; active.current = request;
    setPending(true); setMessage(null); setOptions([]);
    try {
      // Only the selected passage and explicit instruction leave this component.
      // The native boundary additionally supplies saved editorial preferences.
      // The provider is either an explicit offline sample or the author's
      // native project connection. There is no automatic remote fallback.
      const reply = await requestRevisions(provider, { text: capture.original, intent, instruction, paragraphCount: capture.segments.length, signal: request.controller.signal });
      if (active.current !== request || request.controller.signal.aborted) return;
      if (reply.kind === 'options') { setOptions(reply.alternatives); setMessage(reply.judgment ?? null); }
      else if (reply.kind === 'error') setMessage(`${reply.message}${reply.retryAfterMs ? ` Retry after ${Math.ceil(reply.retryAfterMs / 1000)} seconds.` : ''}`);
      else setMessage(reply.reason);
    } catch { if (active.current === request) setMessage('Could not obtain valid alternatives. Your original passage is unchanged.'); }
    finally { if (active.current === request) { active.current = null; setPending(false); } }
  };
  const accept = (text: string) => {
    if (!capture) return;
    const reason = checkSelection(capture, { sessionKey, documentJson: JSON.stringify(editor.getJSON()), editable: editor.isEditable }) ?? checkReplacement(text);
    if (reason) { setMessage(reason); return; }
    try {
      const { state, view } = editor;
      const plan = buildParagraphRevision(capture, text);
      const nodes = plan.blocks.map(block => state.schema.nodeFromJSON(block));
      const tr = closeHistory(state.tr).replaceWith(plan.from, plan.to, Fragment.fromArray(nodes));
      tr.setSelection(TextSelection.create(tr.doc, plan.selectionFrom, plan.selectionTo));
      tr.setMeta('revisionAcceptance', { requestId: capture.requestId, provider: provider.label });
      view.dispatch(tr.scrollIntoView());
      // Close the accepted change's history group before subsequent typing.
      view.dispatch(closeHistory(editor.state.tr).setMeta('addToHistory', false));
      close(); editor.commands.focus();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'The selection could not be replaced.'); }
  };
  const replacementError = (text:string) => { try { if(capture)splitRevision(text,capture.segments.length); return null; } catch(e) { return e instanceof Error?e.message:'Invalid paragraph structure'; } };
  const showBar = !capture && !editor.state.selection.empty && editor.isEditable && !!place && dismissed !== selectionKey();
  const keep = (e: ReactMouseEvent) => e.preventDefault(); // keep the text selected
  return <section className="selection-assist" aria-label="Contextual revision">
    {showBar && <div className="selection-toolbar" role="toolbar" aria-label="Selected text" style={{ top: place!.top, left: place!.left }}
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setDismissed(selectionKey()); editor.commands.focus(); } }}>
      <button type="button" onMouseDown={keep} onClick={() => open(true)} title="Show a few alternative versions">Suggest</button>
      <button ref={openButton} type="button" onMouseDown={keep} onClick={() => open(false)} title="Choose how to revise it">Rewrite…</button>
      {(onDiscuss || onValidate) && <span className="sep" aria-hidden="true" />}
      {onDiscuss && <button type="button" onMouseDown={keep} onClick={() => share(onDiscuss)} title="Talk about this passage in the chat">Discuss</button>}
      {onValidate && <button type="button" onMouseDown={keep} onClick={() => share(onValidate)} title="Check it against the story bible and earlier scenes">Validate</button>}
      {onSynonyms && wordChoice() && <button type="button" onMouseDown={keep} onClick={() => { const c = wordChoice(); if (c) onSynonyms(c.word, c.sentence); }} title="Ask the assistant for other words that fit this sentence">Other words</button>}
    </div>}
    {!capture && message && <p role="status">{message}</p>}
    {capture && <div className="revision-panel" style={panelAt} role="region" aria-labelledby="revision-heading" onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }}>
      <h3 id="revision-heading" tabIndex={-1} ref={heading}>Revise the selected passage</h3>
      <p className="muted">{provider.isMock ? 'Sample alternatives for trying things out — no AI is connected.' : provider.label} Nothing changes until you accept a version, and Undo always works.{capture.segments.length > 1 ? ` Keep the ${capture.segments.length} paragraphs, separated by a blank line.` : ''}</p>
      {!provider.isMock && <p className="transmission-note">Sends only this passage, your note and your editing preferences — not the rest of the book.</p>}
      <label>Make it <select value={intent} onChange={e => { cancel(); setOptions([]); setIntent(e.target.value as RevisionIntent); }}>
        <option value="clarify">Clearer</option><option value="tighten">Tighter</option><option value="subtext">More subtext</option><option value="mechanics">Fix spelling and grammar</option>
      </select></label>
      <label>What should this convey? <input value={instruction} maxLength={1000} onChange={e => { cancel(); setOptions([]); setInstruction(e.target.value); }} placeholder="Optional — what this moment needs to do" /></label>
      <details open><summary>Original passage</summary><blockquote>{capture.original}</blockquote></details>
      <button type="button" disabled={pending || !!validity} onClick={() => void suggest()}>Show {provider.isMock ? 'sample ' : ''}alternatives</button>
      {pending && <button type="button" onClick={cancel}>Cancel request</button>}
      <button type="button" onClick={close}>Keep original</button>
      {(validity || message) && <p role="status">{validity ?? message}</p>}
      {options.map((option, i) => <div className="revision-option" key={i}>
        <h4>{option.label}</h4><p>{option.note}</p>
        <label htmlFor={`${fieldId}-alt-${i}`}>Alternative {i + 1}</label><textarea id={`${fieldId}-alt-${i}`} value={option.text} maxLength={8000} onChange={e => setOptions(old => old.map((o, j) => j === i ? { ...o, text: e.target.value } : o))} />
        <TextComparison original={capture.original} alternative={option.text} />
        {replacementError(option.text)&&<p role="status">{replacementError(option.text)}</p>}
        <button type="button" disabled={!!validity || !!replacementError(option.text)} onClick={() => accept(option.text)}>Accept alternative {i + 1}</button>
      </div>)}
      <details className="manual-alternative"><summary>Write your own alternative</summary>
        <label htmlFor={`${fieldId}-manual`}>Your alternative</label><textarea id={`${fieldId}-manual`} value={manual} maxLength={8000} onChange={e => setManual(e.target.value)} />
        <TextComparison original={capture.original} alternative={manual} />
        {replacementError(manual)&&<p role="status">{replacementError(manual)}</p>}
        <button type="button" disabled={!!validity || manual === capture.original || !!replacementError(manual)} onClick={() => accept(manual)}>Accept my alternative</button>
      </details>
    </div>}
  </section>;
}
function TextComparison({ original, alternative }: { original: string; alternative: string }) {
  const diff = compareTexts(original, alternative);
  return <p className="revision-diff" aria-label="Change comparison">{diff.prefix}<del>{diff.removed}</del><ins>{diff.added}</ins>{diff.suffix}</p>;
}
