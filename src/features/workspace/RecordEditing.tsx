// Small building blocks for editing story records in place (UX plan stage 4).
// Records stay readable by default; "Edit" turns one into a short form.
import { useState } from 'react';
import type { AuthorWorkspace } from '../../domain/workspace';
import { acceptSuggestion, dismissSuggestion } from '../../domain/authorEdits';

export type Change = (f: (w: AuthorWorkspace) => void) => void;

export interface Field<K extends string> {
  key: K; label: string; kind?: 'line' | 'area' | 'choice';
  options?: ReadonlyArray<readonly [value: string, label: string]>;
  required?: boolean;
}

/** One record as a form. Saving reports the values; errors from the save
 *  (a missing title, a store that refuses) are shown in the form. */
export function RecordForm<K extends string>({ label, fields, initial, saveLabel = 'Save', onSave, onCancel }: {
  label: string; fields: ReadonlyArray<Field<K>>; initial: Record<K, string>;
  saveLabel?: string; onSave: (values: Record<K, string>) => void | Promise<void>; onCancel: () => void;
}) {
  const [values, setValues] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (key: K, value: string) => setValues(v => ({ ...v, [key]: value }));
  const submit = async () => {
    setError(null); setBusy(true);
    try { await onSave(values); } catch (e) { setError(e instanceof Error ? e.message : 'That could not be saved.'); } finally { setBusy(false); }
  };
  const missing = fields.some(f => f.required && !values[f.key].trim());
  return <form className="record-form" aria-label={label} onSubmit={e => { e.preventDefault(); void submit(); }}
    onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); } }}>
    {fields.map((f, i) => <label key={f.key}>{f.label}
      {f.kind === 'area' ? <textarea rows={3} maxLength={12000} autoFocus={i === 0} value={values[f.key]} onChange={e => set(f.key, e.target.value)} />
        : f.kind === 'choice' ? <select value={values[f.key]} onChange={e => set(f.key, e.target.value)}>{f.options!.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        : <input type="text" maxLength={500} autoFocus={i === 0} value={values[f.key]} onChange={e => set(f.key, e.target.value)} />}
    </label>)}
    {error && <p className="error-text" role="alert">{error}</p>}
    <div className="button-row"><button type="submit" className="primary" disabled={busy || missing}>{saveLabel}</button><button type="button" className="quiet" disabled={busy} onClick={onCancel}>Cancel</button></div>
  </form>;
}

/** Edit / Remove for one record. Remove asks once, in place. */
export function RecordActions({ name, onEdit, onRemove, editLabel = 'Edit', removeLabel = 'Remove' }: { name: string; onEdit?: () => void; onRemove?: () => void; editLabel?: string; removeLabel?: string }) {
  const [confirming, setConfirming] = useState(false);
  if (confirming) return <span className="record-actions" role="group" aria-label={`Remove ${name}?`}>
    <span className="muted">Remove this?</span>
    <button type="button" className="link-button danger" onClick={() => { setConfirming(false); onRemove?.(); }}>Yes, remove</button>
    <button type="button" className="link-button" onClick={() => setConfirming(false)}>Keep</button>
  </span>;
  return <span className="record-actions">
    {onEdit && <button type="button" className="link-button" aria-label={`${editLabel} ${name}`} onClick={onEdit}>{editLabel}</button>}
    {onRemove && <button type="button" className="link-button" aria-label={`${removeLabel} ${name}`} onClick={() => setConfirming(true)}>{removeLabel}</button>}
  </span>;
}

/** Shown beside a record the author owns when the assistant read it differently. */
export function Suggestions({ document: w, target, change }: { document: AuthorWorkspace; target: string; change: Change }) {
  const mine = (w.documentation.suggestions ?? []).filter(g => g.target === target);
  if (!mine.length) return null;
  return <>{mine.map(g => <div key={g.id} className="record-suggestion" role="note" aria-label="The assistant reads this differently">
    <p><strong>The assistant reads this differently.</strong> Yours is kept unless you choose otherwise.</p>
    <blockquote>{g.proposed}</blockquote>
    {g.reason && <p className="muted">{g.reason}</p>}
    <div className="button-row">
      <button type="button" onClick={() => change(d => acceptSuggestion(d, g.id))}>{g.value !== undefined ? 'Use the assistant’s version' : 'Let the assistant update this'}</button>
      <button type="button" className="quiet" onClick={() => change(d => dismissSuggestion(d, g.id))}>Keep mine</button>
    </div>
  </div>)}</>;
}

/** A small mark on records the author wrote or edited. */
export const Mine = () => <span className="tag mine" title="You wrote or edited this. The assistant will not change it unless you say so.">Yours</span>;
