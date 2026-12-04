import { cardSourceDescriptors } from '../domain/sourceContracts';
import type { SourceDescriptor } from '../domain/sourceContracts';
import { ReferencePreview } from './workspace/ReferencePreview';
import { cardReferenceStatus } from '../domain/referenceLibrary';
import { useState } from 'react';
import type { DerivedEntity, DerivedFact, FactSupport, SceneSummary } from '../domain/types';
import type { AuthorWorkspace } from '../domain/workspace';
import type { NotebookCard } from '../domain/documentation';
import { effectiveEntity, effectiveFact } from '../domain/documentation';
import { removeCard, saveCard, setEntityProfile } from '../domain/authorEdits';
import { Mine, RecordActions, RecordForm, Suggestions } from './workspace/RecordEditing';
import type { Change, Field } from './workspace/RecordEditing';

export type ReviewStatus = 'provisional' | 'confirmed' | 'disputed' | 'superseded';
const KIND: Record<string, string> = { character: 'Character', place: 'Place', item: 'Thing', organization: 'Group', other: 'Other' };
const SCOPE: Record<string, string> = { explicit_narration: 'Narration', character_belief: 'Belief', reported_claim: 'Reported claim', inference: 'Inference' };
const CARD_KINDS: ReadonlyArray<readonly [NotebookCard['kind'], string]> = [['character', 'Character'], ['place', 'Place'], ['item', 'Thing'], ['world_rule', 'Rule of the world'], ['note', 'Note']];
const CARD_FIELDS: ReadonlyArray<Field<'kind' | 'name' | 'text'>> = [
  { key: 'kind', label: 'Kind', kind: 'choice', options: CARD_KINDS }, { key: 'name', label: 'Name', required: true }, { key: 'text', label: 'What is true about it', kind: 'area' },
];
const human = (value: string) => value.replace(/[_-]+/g, ' ').trim();

interface Props {
  projectId: string;
  document: AuthorWorkspace; entities: DerivedEntity[]; facts: DerivedFact[]; supports: FactSupport[]; summaries: SceneSummary[];
  preferredNames?: Record<string, string>; sceneTitles?: Record<string, string>;
  /** Show this record first: the list opens filtered to its name. */
  focusName?: string;
  onOpenSupport: (support: FactSupport) => void; onReread?: () => void; onIndicate: (text: string) => void;
  /** Edit the author's own notes, names and cards. */
  change: Change;
  /** Set (or with null, clear) the author's corrected value for a recorded detail. */
  onCorrectFact: (factId: string, value: string | null, note: string | null) => Promise<void>;
  /** Mark a recorded detail as wrong, or bring it back. */
  onFactReview: (factId: string, status: ReviewStatus) => Promise<void>;
}

/** People, places, things and what is known about them. The assistant gathers
 *  these from saved scenes with a link to the passage; the author can correct
 *  any of them here or in chat. A correction never changes the prose, and the
 *  passage it came from stays inspectable. */
export function Lorebook(p: Props) {
  const [reference, setReference] = useState<SourceDescriptor | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [filter, setFilter] = useState(p.focusName ?? '');
  const entities = p.entities.map(e => effectiveEntity(e, p.document)), facts = p.facts.map(f => effectiveFact(f, p.document));
  const profile = (id: string) => p.document.entity_profiles.find(x => x.entity_id === id);
  const clarified = (id: string) => p.document.documentation.clarifications.find(c => c.target === 'entity' && c.target_id === id);
  const displayName = (e: DerivedEntity) => clarified(e.entity_id)?.value || profile(e.entity_id)?.preferred_name || p.preferredNames?.[e.entity_id] || e.name;
  const sceneName = (id: string) => p.sceneTitles?.[id] ?? 'Removed scene'; const q = filter.trim().toLowerCase();
  const shown = entities.filter(e => !q || [displayName(e), ...e.aliases, ...facts.filter(f => f.subject_entity_id === e.entity_id).map(f => `${f.predicate} ${f.author_value ?? f.value}`)].join(' ').toLowerCase().includes(q));

  const factRow = (f: DerivedFact) => {
    const mine = p.supports.filter(s => s.fact_id === f.fact_id).sort((a, b) => Number(a.stale) - Number(b.stale));
    const holder = entities.find(e => e.entity_id === f.holder_entity_id), key = `fact:${f.fact_id}`, wrong = f.review_status === 'disputed';
    const label = `${human(f.predicate)}: ${f.author_value ?? f.value}`;
    return <li key={f.fact_id} className={`fact stale-${f.stale ? 'yes' : 'no'}${wrong ? ' disputed' : ''}`}>
      <p><span className="predicate">{human(f.predicate)}</span>: <strong>{f.value}</strong> <span className="tag">{SCOPE[f.epistemic_scope] ?? f.epistemic_scope}{holder ? ` · ${displayName(holder)}` : ''}</span>{f.time_label && <span className="tag">{f.time_label}</span>}{f.stale && <span className="tag stale">Source changed</span>}{wrong && <span className="tag stale">Marked wrong by you</span>}</p>
      {f.author_value !== null && <p className="author-clarification"><Mine /> <strong>Your correction:</strong> {f.author_value}. The passage still says “{f.value}”; your writing was not changed.</p>}
      {f.author_note && <p className="muted">{f.author_note}</p>}
      <div className="fact-sources">{mine.map(s => <button key={s.support_id} type="button" className={`link-button support-link ${s.stale ? 'support-stale' : 'support-live'}`} onClick={() => p.onOpenSupport(s)}>“{s.exact_quote.slice(0, 60)}{s.exact_quote.length > 60 ? '…' : ''}” · {sceneName(s.scene_id)}{s.stale ? ' (earlier draft)' : ''}</button>)}</div>
      {editing === key
        ? <RecordForm label={`Correct ${human(f.predicate)}`} fields={[{ key: 'value', label: `${human(f.predicate)} should be` }, { key: 'note', label: 'Why (optional)', kind: 'area' }]} initial={{ value: f.author_value ?? f.value, note: f.author_note ?? '' }}
            onSave={async v => { const value = v.value.trim(); await p.onCorrectFact(f.fact_id, value && value !== f.value ? value : null, v.note.trim() || null); setEditing(null); }} onCancel={() => setEditing(null)} />
        : <span className="record-actions">
            <button type="button" className="link-button" aria-label={`${f.author_value !== null ? 'Change correction:' : 'Correct'} ${label}`} onClick={() => setEditing(key)}>{f.author_value !== null ? 'Change correction' : 'Correct'}</button>
            {f.author_value !== null && <button type="button" className="link-button" aria-label={`Remove correction: ${label}`} onClick={() => void p.onCorrectFact(f.fact_id, null, null)}>Remove correction</button>}
            <button type="button" className="link-button" aria-label={wrong ? `Not wrong after all: ${label}` : `Mark as wrong: ${label}`} onClick={() => void p.onFactReview(f.fact_id, wrong ? 'provisional' : 'disputed')}>{wrong ? 'Not wrong after all' : 'Mark as wrong'}</button>
            <button type="button" className="link-button" onClick={() => p.onIndicate(`The notebook records "${label}" [fact:${f.fact_id}]. My clarification: `)}>Clarify in chat</button>
          </span>}
    </li>;
  };

  const cardForm = (card?: NotebookCard) => <RecordForm key={card?.id ?? 'new'} label={card ? `Edit ${card.name}` : 'New note'} fields={CARD_FIELDS} saveLabel={card ? 'Save' : 'Add'}
    initial={{ kind: card?.kind ?? 'character', name: card?.name ?? '', text: card?.text ?? '' }}
    onSave={v => { p.change(d => { saveCard(d, { kind: v.kind as NotebookCard['kind'], name: v.name, text: v.text }, card?.id); }); setEditing(null); }} onCancel={() => setEditing(null)} />;

  return <div className="lorebook">
    <p className="muted small">People, places and details gathered from your saved scenes, each linked to its passage. Correct anything here or in chat; your corrections are kept and never change your writing.</p>
    <div className="lorebook-tools"><input aria-label="Find a character, place or detail" type="search" value={filter} onChange={e => setFilter(e.target.value)} placeholder="Find a character, place or detail" /><button type="button" onClick={() => setEditing('card:new')}>Add a note</button>{p.onReread && <button type="button" className="quiet" onClick={p.onReread}>Read this scene again</button>}</div>
    {editing === 'card:new' && cardForm()}
    <ul className="entity-list">{shown.map(e => {
      const own = profile(e.entity_id), key = `entity:${e.entity_id}`;
      return <li key={e.entity_id} className="entity">
        <div className="entity-head"><strong>{displayName(e)}</strong><span className="kind">{KIND[e.kind] ?? e.kind}</span>{own?.preferred_name && own.preferred_name !== e.name && <span className="muted">in the text: {e.name}</span>}{e.stale && <span className="tag stale">Earlier sources</span>}</div>
        {e.description && <p>{e.description}</p>}
        {own?.notes && <p className="author-clarification"><Mine /> {own.notes}</p>}
        {clarified(e.entity_id)?.note && <p className="author-clarification">From your conversation: {clarified(e.entity_id)!.note}</p>}
        {e.identity_target && <p className="muted">Treated as the same as {displayName(entities.find(x => x.entity_id === e.identity_target) ?? e)}, following your conversation.</p>}
        {e.author_separated && <p className="muted">Kept distinct from same-name entries.</p>}
        {editing === key
          ? <RecordForm label={`Edit ${displayName(e)}`} fields={[{ key: 'name', label: 'Name you use' }, { key: 'notes', label: 'Your notes', kind: 'area' }]} initial={{ name: own?.preferred_name || displayName(e), notes: own?.notes ?? '' }}
              onSave={v => { p.change(d => setEntityProfile(d, e.entity_id, v.name.trim() === e.name ? '' : v.name, v.notes)); setEditing(null); }} onCancel={() => setEditing(null)} />
          : <span className="record-actions"><button type="button" className="link-button" aria-label={`Rename or add notes: ${displayName(e)}`} onClick={() => setEditing(key)}>Rename or add notes</button><button type="button" className="link-button" onClick={() => p.onIndicate(`About "${displayName(e)}" [entity:${e.entity_id}]: `)}>Clarify in chat</button></span>}
        <ul className="fact-list">{facts.filter(f => f.subject_entity_id === e.entity_id).map(factRow)}</ul>
      </li>;
    })}</ul>
    {!entities.length && <p className="empty-state">People, places, things and details appear here as the assistant reads your saved scenes. You can add your own notes at any time.</p>}
    <ul className="fact-list">{facts.filter(f => !entities.some(e => e.entity_id === f.subject_entity_id)).map(factRow)}</ul>
    {p.document.documentation.cards.filter(c => !q || `${c.name} ${c.text}`.toLowerCase().includes(q)).map(c => editing === `card:${c.id}` ? cardForm(c) : <article key={c.id} className="story-card">
      <h3>{c.name}</h3><span className="tag">{CARD_KINDS.find(([k]) => k === c.kind)?.[1] ?? c.kind} · {cardReferenceStatus(p.document, c)}</span>{c.certainty === 'author_intent' && <Mine />}
      <p>{c.text}</p>
      <p className="muted">{c.certainty === 'author_intent' ? 'Your intent. It is not checked against the manuscript.' : 'The assistant’s working note, from your references or conversation.'}</p>
      <div className="button-row">{cardSourceDescriptors(p.projectId, c, p.document.documentation.references).map((source, i) => source.kind === 'reference' ? <button key={i} type="button" onClick={() => setReference(source)}>{source.precision === 'passage' ? 'Open exact reference passage' : 'Open reference document'} · v{source.revision}</button> : null)}</div>
      <Suggestions document={p.document} target={`card:${c.id}`} change={p.change} />
      <RecordActions name={c.name} onEdit={() => setEditing(`card:${c.id}`)} onRemove={() => p.change(d => removeCard(d, c.id))} />
      <button type="button" className="link-button" onClick={() => p.onIndicate(`About reference note "${c.name}" [card:${c.id}]: `)}>Clarify in chat</button>
    </article>)}
    {p.summaries.some(s => !s.stale) && <section><h3>Scene by scene</h3>{p.summaries.filter(s => !s.stale).map(s => <p key={`${s.scene_id}:${s.input_revision}`}><strong>{sceneName(s.scene_id)}</strong>: {s.summary}</p>)}</section>}
    {reference && <ReferencePreview source={reference} w={p.document} onClose={() => setReference(null)} />}
  </div>;
}
