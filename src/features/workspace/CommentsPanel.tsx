import { useMemo, useState } from 'react';
import type { EvidenceAnchor, ProjectState } from '../../domain/types';
import type { AuthorWorkspace } from '../../domain/workspace';
import type { ProofPreferences } from '../../domain/proofPreferences';
import { nameComments, ownComments, storyIssues, wordingComments } from '../../domain/comments';
import type { NameVariant } from '../../domain/storyNames';
import { blocksFromDoc, parseDoc } from '../../domain/editorProjection';
import { editAuthorComment, locateComment, removeAuthorComment, setAuthorCommentStatus } from '../../domain/authorComments';
import type { AuthorComment } from '../../domain/authorComments';
import { RecordActions, RecordForm } from './RecordEditing';
import type { CommentScope, WordingGroup, WordingOccurrence } from '../../domain/comments';
import { FindingCard } from './ReviewPanel';

interface Props {
  state: ProjectState;
  document: AuthorWorkspace;
  change: (f: (w: AuthorWorkspace) => void) => void;
  currentSceneId: string | null;
  proofPreferences: ProofPreferences;
  /** The wording watch can be switched off in Settings → Proofreading. */
  wordingEnabled: boolean;
  /** "Allow this wording in this book": the existing book-level exception. */
  onAllowWording: (text: string) => Promise<void>;
  onOpenSource: (a: EvidenceAnchor) => void;
  onOpenScene: (id: string) => void;
  /** Open the scene with this exact stretch of text selected. */
  onOpenPassage: (sceneId: string, focus: { blockId: string; start: number; end: number }) => void;
}
type Kind = 'all' | 'mine' | 'story' | 'names' | 'wording';
type Reach = 'book' | 'chapter' | 'scene';

/** Everything marked for the author's attention, in one list: issues with the
 *  story itself, and AI-sounding wording. Spelling and grammar are not comments. */
export function CommentsPanel(p: Props) {
  const { state, document: w } = p;
  const [view, setView] = useState<'open' | 'all'>('open');
  const [kind, setKind] = useState<Kind>('all');
  const [reach, setReach] = useState<Reach>('book');
  const [error, setError] = useState<string | null>(null);
  const current = state.scenes.find(s => s.scene_id === p.currentSceneId && !s.deleted);
  const scope: CommentScope = reach === 'scene' && current ? { kind: 'scene', scene_id: current.scene_id } : reach === 'chapter' && current ? { kind: 'chapter', chapter_id: current.chapter_id } : { kind: 'book' };
  const scopeKey = JSON.stringify(scope);
  const issues = kind === 'all' || kind === 'story' ? storyIssues(w, state, scope, view === 'all') : [];
  const mine = kind === 'all' || kind === 'mine' ? ownComments(w, state, scope, view === 'all') : [];
  const [editing, setEditing] = useState<string | null>(null);
  // Scanning every saved scene is cheap but not free: redo it only when the
  // saved text, the book's wording choices or the scope change.
  const signature = state.scenes.map(s => `${s.scene_id}:${s.revision}:${s.deleted ? 1 : 0}:${s.chapter_id}:${s.order_index}`).join('|');
  const wording = useMemo<WordingGroup[]>(() => p.wordingEnabled && (kind === 'all' || kind === 'wording') ? wordingComments(state, p.proofPreferences, scope) : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [signature, p.proofPreferences, p.wordingEnabled, kind, scopeKey]);
  const namesKey = `${state.entities.map(e => `${e.entity_id}:${e.name}:${e.aliases.join(',')}:${e.review_status}`).join('|')}#${w.documentation.cards.map(c => `${c.kind}:${c.name}`).join('|')}#${w.entity_profiles.map(x => x.preferred_name).join('|')}`;
  const names = useMemo<NameVariant[]>(() => kind === 'all' || kind === 'names' ? nameComments(w, state, p.proofPreferences, scope) : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [signature, namesKey, p.proofPreferences, kind, scopeKey]);
  const sceneTitle = (id: string) => state.scenes.find(s => s.scene_id === id)?.title ?? 'Removed scene';
  const total = issues.length + mine.length + names.length + wording.length;
  /** Where the commented words are now, or null if that paragraph was rewritten. */
  const whereNow = (c: AuthorComment) => {
    const scene = state.scenes.find(s => s.scene_id === c.scene_id), doc = scene?.head_json ? parseDoc(scene.head_json) : null;
    const block = doc ? blocksFromDoc(doc).find(b => b.uid === c.block_id) : undefined;
    return block ? locateComment(c, block.text) : null;
  };
  const different = async (v: NameVariant) => { setError(null); try { await p.onAllowWording(v.key); } catch (e) { setError(e instanceof Error ? e.message : 'That choice could not be saved.'); } };
  const allow = async (group: WordingGroup) => { setError(null); try { await p.onAllowWording(group.occurrences[0].text); } catch (e) { setError(e instanceof Error ? e.message : 'That choice could not be saved.'); } };
  const passage = (o: WordingOccurrence) => <button key={`${o.scene_id}:${o.block_id}:${o.from}`} type="button" className="comment-passage" title="Go to this passage"
    onClick={() => p.onOpenPassage(o.scene_id, { blockId: o.block_id, start: o.from, end: o.to })}>
    <span className="muted">{sceneTitle(o.scene_id)}</span>
    <span className="comment-quote">{o.before.length === 48 ? '…' : ''}{o.before}<mark>{o.text}</mark>{o.after}{o.after.length === 48 ? '…' : ''}</span>
  </button>;

  return <div className="comments-panel">
    <div className="comments-head" role="group" aria-label="Which comments to show">
      <div className="segmented" role="radiogroup" aria-label="Comments to show">
        <button type="button" role="radio" aria-checked={view === 'open'} onClick={() => setView('open')}>Needs attention</button>
        <button type="button" role="radio" aria-checked={view === 'all'} onClick={() => setView('all')}>All</button>
      </div>
      <select aria-label="Kind of comment" value={kind} onChange={e => setKind(e.target.value as Kind)}><option value="all">All kinds</option><option value="mine">Your comments</option><option value="story">Story issues</option><option value="names">Name check</option><option value="wording">AI-sounding wording</option></select>
      <select aria-label="Where" value={reach} onChange={e => setReach(e.target.value as Reach)}><option value="book">Whole book</option><option value="chapter" disabled={!current}>This chapter</option><option value="scene" disabled={!current}>This scene</option></select>
    </div>
    <p className="muted small" role="status">{total === 0 ? (view === 'open' ? 'Nothing needs your attention here.' : 'No comments here.') : `${total} ${total === 1 ? 'comment' : 'comments'}`}{(kind === 'all' || kind === 'wording') && !p.wordingEnabled ? ' The wording watch is switched off in Settings → Proofreading.' : ''}</p>
    {error && <p className="error-text" role="alert">{error}</p>}

    {mine.length > 0 && <section aria-label="Your comments"><h3 className="comments-kind">Your comments</h3>
      {mine.map(c => { const at = whereNow(c); return editing === c.id
        ? <RecordForm key={c.id} label="Edit comment" fields={[{ key: 'text', label: 'Your note', kind: 'area' }, { key: 'kind', label: 'Kind', kind: 'choice', options: [['comment', 'Comment'], ['fix', 'Fix later']] }]} initial={{ text: c.text, kind: c.kind }}
            onSave={v => { p.change(d => editAuthorComment(d, c.id, v.text, v.kind as AuthorComment['kind'])); setEditing(null); }} onCancel={() => setEditing(null)} />
        : <article key={c.id} className={`own-comment${c.status === 'done' ? ' done' : ''}`}>
          <div className="finding-meta">{c.kind === 'fix' && <span className="tag stale">Fix later</span>}{c.status === 'done' && <span className="tag ok">done</span>}{!at && <span className="tag">the passage has changed</span>}</div>
          <button type="button" className="comment-passage" title="Go to this passage" onClick={() => at ? p.onOpenPassage(c.scene_id, { blockId: c.block_id, start: at.from, end: at.to }) : p.onOpenScene(c.scene_id)}>
            <span className="muted">{sceneTitle(c.scene_id)}</span><span className="comment-quote"><mark>{c.quote}</mark></span></button>
          {c.text && <p>{c.text}</p>}
          <div className="button-row">
            <button type="button" onClick={() => p.change(d => setAuthorCommentStatus(d, c.id, c.status === 'open' ? 'done' : 'open'))}>{c.status === 'open' ? 'Done' : 'Reopen'}</button>
            <RecordActions name="comment" onEdit={() => setEditing(c.id)} onRemove={() => p.change(d => removeAuthorComment(d, c.id))} removeLabel="Delete" />
          </div>
        </article>; })}
    </section>}

    {issues.length > 0 && <section aria-label="Story issues"><h3 className="comments-kind">Story issues</h3>
      {issues.map(f => <FindingCard key={f.id} finding={f} state={state} change={p.change} onOpenSource={p.onOpenSource} onOpenScene={p.onOpenScene} />)}
    </section>}

    {names.length > 0 && <section aria-label="Name check"><h3 className="comments-kind">Name check</h3>
      <p className="muted small">Names spelled almost like a commoner one, which may be slips. Found on this computer; nothing was sent.</p>
      {names.map(v => <details className="wording-comment" key={v.key}>
        <summary><strong>{v.rare.text}</strong><span className="muted"> · {v.rare.count} {v.rare.count === 1 ? 'time' : 'times'}; “{v.usual.text}” {v.usual.count} {v.usual.count === 1 ? 'time' : 'times'}{v.known ? ', and in your story records' : ''}</span></summary>
        <div className="comment-passages">{v.occurrences.map(passage)}</div>
        <div className="button-row"><button type="button" onClick={() => void different(v)} title="Stop mentioning this pair. You can undo this under Settings → Proofreading, with the wording you have allowed.">These are different names</button></div>
      </details>)}
    </section>}

    {wording.length > 0 && <section aria-label="AI-sounding wording"><h3 className="comments-kind">AI-sounding wording</h3>
      <p className="muted small">Words and phrases readers have come to associate with AI writing. Found on this computer; nothing was sent. Keep any that serve the scene.</p>
      {wording.map(group => <details className="wording-comment" key={group.key}>
        <summary><strong>{group.label}</strong><span className="muted"> · {group.occurrences.length} {group.occurrences.length === 1 ? 'place' : 'places'}</span></summary>
        <div className="comment-passages">{group.occurrences.slice(0, 50).map(passage)}{group.occurrences.length > 50 && <p className="muted small">And {group.occurrences.length - 50} more.</p>}</div>
        <div className="button-row"><button type="button" onClick={() => void allow(group)}>Allow this wording in this book</button></div>
      </details>)}
    </section>}

    {total === 0 && !w.findings.length && !w.documentation.author_comments?.length && kind !== 'wording' && kind !== 'names' && <p className="empty-state">Your own comments (select some text and choose Comment), the assistant’s notes on continuity, development and pacing, and AI-sounding wording found in your saved scenes all collect here. No comments doesn’t mean nothing to improve; the assistant won’t invent problems.</p>}
  </div>;
}
