import { useEffect, useMemo, useRef, useState } from 'react';
import type { Repository } from '../adapters/repository';
import type { ProjectState } from '../domain/types';
import type { AuthorWorkspace } from '../domain/workspace';
import type { SourceDescriptor } from '../domain/sourceContracts';
import type { PassageReadResult } from '../domain/sourceRetrieval';
import { referenceStatus } from '../domain/referenceLibrary';
import { searchBook, readBookPassages } from '../services/bookRetrieval';
import type { BookSearchResult } from '../services/bookRetrieval';

interface Props {
  repo: Repository;
  instance: number;
  state: ProjectState;
  workspace: AuthorWorkspace;
  focusId: string | null;
  /** The question or search terms the author typed in the chat. */
  query: string;
  onSource: (source: SourceDescriptor) => void;
  onClose: () => void;
}

/** Local passage search, shown as a card in the chat. The question comes from
 *  the chat composer; there is no second question box. No AI request is made,
 *  and reading a result never flushes, replaces or moves the writing surface. */
export function BookSearch({ repo, instance, state, workspace, focusId, query, onSource, onClose }: Props) {
  const handle = useMemo(() => repo.forSession(), [repo, instance]);
  const [entity, setEntity] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [result, setResult] = useState<BookSearchResult | null>(null);
  const [read, setRead] = useState<PassageReadResult | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outdated, setOutdated] = useState(false);
  const request = useRef<AbortController | null>(null);

  const start = async () => {
    request.current?.abort();
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setError(null); setRead(null); setOutdated(false);
    try {
      const r = await searchBook(handle, { query, focus_scene_id: focusId, entity_ids: entity ? [entity] : [], historical_reference_ids: history }, controller.signal);
      if (controller.signal.aborted || request.current !== controller) return;
      setResult(r); setSelected(r.candidates.slice(0, Math.min(6, r.candidates.length)).map(c => c.key));
    } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Search failed'); }
    finally { if (request.current === controller) setBusy(false); }
  };
  const open = async () => {
    if (!result) return;
    request.current?.abort();
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setError(null); setRead(null);
    try {
      const r = await readBookPassages(handle, result, selected, controller.signal);
      if (!controller.signal.aborted && request.current === controller) setRead(r);
    } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Passage unavailable'); }
    finally { if (request.current === controller) setBusy(false); }
  };

  // Invalidate on the actual saved-source boundary, not incidental rerenders.
  const signature = JSON.stringify([instance, state.project.structure_revision, state.workspace?.revision, state.chapters.map(c => [c.chapter_id, c.title, c.order_index, c.deleted]), state.scenes.map(s => [s.scene_id, s.revision, s.content_hash, s.title, s.chapter_id, s.order_index, s.deleted]), workspace.documentation.library?.epoch]);
  const searched = useRef<string | null>(null);
  useEffect(() => {
    if (searched.current === null) { searched.current = signature; void start(); return; }
    if (searched.current === signature) return;
    // Saved sources changed: displayed candidates and passages are no longer evidence.
    searched.current = signature;
    request.current?.abort();
    setResult(null); setRead(null); setSelected([]); setBusy(false); setOutdated(true);
    setHistory(h => h.filter(id => referenceStatus(workspace.documentation.references, workspace.documentation.library, id) === 'historical'));
    setEntity(id => state.entities.some(e => e.entity_id === id && !e.stale) ? id : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
  // Unmount (and React's development remount): stop the read and let a remount search afresh.
  useEffect(() => () => { request.current?.abort(); searched.current = null; }, []);

  const historical = workspace.documentation.references.filter(r => referenceStatus(workspace.documentation.references, workspace.documentation.library, r.id) === 'historical');
  const entities = state.entities.filter(e => !e.stale);

  return <article className="chat-message assistant book-search" data-testid="book-search" aria-label={`Passages for: ${query}`}>
    <header><strong>Passages for: {query}</strong><button type="button" className="quiet" aria-label="Close passage results" onClick={onClose}>×</button></header>
    <p className="muted">Found on this computer in your saved scenes and references. Nothing was sent to an AI.</p>
    {busy && <p role="status">Reading local sources… <button type="button" className="link-button" onClick={() => { request.current?.abort(); setBusy(false); }}>Cancel</button></p>}
    {error && <p role="alert">{error}</p>}
    {outdated && <p role="status">Your saved writing or references changed after this search. <button type="button" onClick={() => void start()}>Search again</button></p>}

    {result && <div>
      <p role="status">{result.candidates.length === 1 ? '1 possible passage.' : `${result.candidates.length} possible passages.`}{result.coverage.pool_limited ? ' There were more than could be listed: try narrower words.' : ''}</p>
      <details><summary>How this search works</summary>
        <p className="muted">It matches your words, and related ones, against your saved scenes and current reference documents. A match is a place to look, not proof the passage was read in full. Indexed or matched does not mean read in full.</p>
        <p className="muted">Searched {result.coverage.searched_windows} of {result.coverage.indexed_windows} stretches of text. {result.coverage.omitted_candidates} or more weaker or overlapping matches are not listed. {result.coverage.excluded_references} excluded references; {result.coverage.historical_versions} older versions kept, {result.coverage.historical_searched} searched; {result.coverage.removed_versions} removed.</p>
        {!!result.expansions.length && <details><summary>Expanded search words</summary><p>{result.expansions.join(', ')}</p></details>}
        {result.notices.map(n => <p className="muted" key={n}>{n}</p>)}
      </details>
      {!result.candidates.length && <p>Nothing matched. The idea may still be in the book in other words.</p>}
      <ul className="search-results">{result.candidates.map(c => <li key={c.key}>
        <label><input type="checkbox" checked={selected.includes(c.key)} disabled={!selected.includes(c.key) && selected.length >= 12} onChange={() => setSelected(s => s.includes(c.key) ? s.filter(x => x !== c.key) : [...s, c.key])} /> <strong>{c.title}</strong> · {c.currentness}</label>
        <p>{c.snippet}</p><small>{c.reasons.join(' · ')}</small>
      </li>)}</ul>
      {!!result.candidates.length && <button type="button" onClick={() => void open()} disabled={busy || !selected.length}>Read selected original passages ({selected.length}/12)</button>}
    </div>}

    {read && <section aria-label="Retrieved original passages">
      <h4>Original source passages</h4>
      <p className="muted">From {read.coverage.opened_sources} {read.coverage.opened_sources === 1 ? 'source' : 'sources'}: {read.coverage.full_scenes + read.coverage.full_references} shown in full, {read.coverage.excerpted_sources} as excerpts.{read.coverage.historical_sources ? ` ${read.coverage.historical_sources} from older versions.` : ''}</p>
      {!!read.coverage.omitted.length && <p role="status">{read.coverage.omitted.length} of the passages you ticked were too long to show together. Tick fewer and read again.</p>}
      {read.passages.map(p => <article key={p.candidate_id}>
        <h5>{p.title} · {p.currentness} · {p.complete_source ? 'in full' : 'excerpt'}</h5>
        {p.segments.map((s, i) => <div key={i}>
          <small>{s.role === 'match' ? 'Match' : 'Nearby text'}</small>
          <blockquote style={{ whiteSpace: 'pre-wrap' }}>{s.text}</blockquote>
          <button type="button" onClick={() => onSource(s.source)}>Open exact source passage</button>
        </div>)}
      </article>)}
    </section>}

    {(entities.length > 0 || historical.length > 0) && <details><summary>Narrow this search</summary>
      {entities.length > 0 && <label>Prioritize an established identity<select value={entity} onChange={e => setEntity(e.target.value)}><option value="">No identity priority</option>{entities.map(e => <option key={e.entity_id} value={e.entity_id}>{e.name} · {e.kind} · {e.entity_id.slice(-8)}</option>)}</select></label>}
      {historical.length > 0 && <><p className="muted">Excluded and removed sources cannot be searched. Retained old versions you tick here will be labeled historical.</p>
        {historical.map(r => <label key={r.id}><input type="checkbox" checked={history.includes(r.id)} disabled={!history.includes(r.id) && history.length >= 12} onChange={() => setHistory(h => h.includes(r.id) ? h.filter(x => x !== r.id) : [...h, r.id])} /> {r.name} v{r.revision}</label>)}</>}
      <button type="button" disabled={busy} onClick={() => void start()}>Search again</button>
    </details>}
  </article>;
}
