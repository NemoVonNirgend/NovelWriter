import { useState } from 'react';
import { recordContextIsCurrent } from '../../domain/referenceLibrary';
import type { EvidenceAnchor, ProjectState } from '../../domain/types';
import { BRIEF_FIELDS, BRIEF_LABELS, latestSummary, manuscriptWords, sceneNote, sortedScenes } from '../../domain/workspace';
import type { AuthorWorkspace, BriefField } from '../../domain/workspace';
import { wordCount } from '../../domain/editorProjection';
import { authorOwns } from '../../domain/documentation';
import { editBrief, saveSceneNote } from '../../domain/authorEdits';
import { ChapterSummaryCard } from '../writing/WritingToolsPanel';
import type { WritingToolsController } from '../writing/WritingToolsPanel';
import { DocumentationLibrary } from './DocumentationLibrary';
import { Mine, RecordActions, RecordForm, Suggestions } from './RecordEditing';
import type { Change } from './RecordEditing';

interface Props {
  change: Change;
  onReferenceAction: (kind: 'replace' | 'exclude' | 'enable' | 'purge', documentId: string, file?: File) => Promise<void>; referenceBusy: boolean;
  state: ProjectState; document: AuthorWorkspace; tools: WritingToolsController; connected: boolean;
  onConfigure: () => void; onOpenScene: (id: string) => void; onOpenSource: (a: EvidenceAnchor) => void;
  onReviewChapter: (ids: string[]) => void; onIndicate: (text: string) => void;
}
const NOTE_FIELDS = [
  { key: 'pov', label: 'Point of view' }, { key: 'time_label', label: 'When, in the story' },
  { key: 'purpose', label: 'What this scene is for', kind: 'area' }, { key: 'notes', label: 'Notes', kind: 'area' },
] as const;

/** What the book is, chapter by chapter. The assistant keeps it up to date;
 *  the author can edit any of it here or correct it in chat. */
export function BookView(p: Props) {
  const w = p.document, scenes = sortedScenes(p.state), total = manuscriptWords(p.state), goal = w.preferences.target_words;
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState<BriefField | ''>('');
  const bookFields = BRIEF_FIELDS.filter(f => f !== 'open_questions');
  const empty = bookFields.filter(f => !w.brief[f]?.text.trim());
  const briefForm = (field: BriefField) => <RecordForm key={field} label={`Edit ${BRIEF_LABELS[field]}`} fields={[{ key: 'text', label: BRIEF_LABELS[field], kind: 'area' }]} initial={{ text: w.brief[field]?.text ?? '' }}
    onSave={v => { p.change(d => editBrief(d, field, v.text)); setEditing(null); setAdding(''); }} onCancel={() => { setEditing(null); setAdding(''); }} />;

  return <div className="book-view">
    <div className="book-stats"><span><strong>{total.toLocaleString()}</strong> words</span><span><strong>{scenes.length}</strong> scenes</span>{goal > 0 && <span className="goal"><progress value={Math.min(total, goal)} max={goal} aria-label="Book word goal" />{Math.round(Math.min(1, total / goal) * 100)}% of {goal.toLocaleString()}</span>}</div>
    <section className="book-brief" aria-label="About the book"><h2>About the book</h2>
      <p className="muted">Your notes about the book, kept up to date by the assistant from your conversations, references and saved writing. Edit anything here; what you write stays as you wrote it.</p>
      <div className="brief-grid">{bookFields.filter(f => w.brief[f]?.text.trim()).map(f => editing === `brief:${f}` ? briefForm(f) : <article key={f} className="brief-card">
        <header><h4>{BRIEF_LABELS[f]}</h4><span className="tag">{w.brief[f]!.status}{!w.brief[f]!.decision_source && !recordContextIsCurrent(w, w.brief[f]!) ? ' · From an earlier version of your references' : ''}</span>{w.brief[f]!.origin === 'author' && <Mine />}</header>
        <p>{w.brief[f]!.text}</p>
        <Suggestions document={w} target={`brief:${f}`} change={p.change} />
        <RecordActions name={BRIEF_LABELS[f]} onEdit={() => setEditing(`brief:${f}`)} onRemove={() => p.change(d => editBrief(d, f, ''))} />
        <button type="button" className="link-button" onClick={() => p.onIndicate(`About ${BRIEF_LABELS[f]} [brief:${f}]: `)}>Clarify in chat</button>
      </article>)}</div>
      {adding && briefForm(adding)}
      <div className="button-row">
        {empty.length > 0 && !adding && <label className="inline-add">Add a note about<select aria-label="Add a note about" value="" onChange={e => setAdding(e.target.value as BriefField)}><option value="">Choose…</option>{empty.map(f => <option key={f} value={f}>{BRIEF_LABELS[f]}</option>)}</select></label>}
        <button type="button" className="quiet" onClick={() => p.onIndicate('I want to explain something about the book: ')}>Tell the assistant about the book</button>
      </div>
    </section>
    <section aria-label="Chapters"><h2>Chapters</h2>{p.state.chapters.filter(c => !c.deleted).sort((a, b) => a.order_index - b.order_index).map(ch => {
      const members = scenes.filter(s => s.chapter_id === ch.chapter_id), saved = members.filter(s => s.revision > 0 && s.plain_text?.trim()).map(s => s.scene_id);
      return <article className="chapter-card" key={ch.chapter_id}>
        <header><h3>{ch.title}</h3><span className="muted">{members.reduce((n, s) => n + wordCount(s.plain_text ?? ''), 0).toLocaleString()} words</span>{saved.length > 0 && p.connected && <button type="button" className="quiet" onClick={() => p.onReviewChapter(saved.slice(0, 12))}>Get feedback</button>}</header>
        {saved.length > 0 && <ChapterSummaryCard chapterId={ch.chapter_id} state={p.state} document={w} tools={p.tools} connected={p.connected} onConfigure={p.onConfigure} onSource={p.onOpenSource} />}
        <ol className="scene-lines">{members.map(s => {
          const note = sceneNote(w, s.scene_id), summary = latestSummary(p.state, s), key = `scene_note:${s.scene_id}`, has = !!(note.notes || note.pov || note.purpose || note.time_label);
          return <li key={s.scene_id} className="scene-line">
            <button type="button" className="link-button" onClick={() => p.onOpenScene(s.scene_id)}>{s.title}</button>
            <p>{summary ?? 'No summary yet.'}</p>
            {editing === key
              ? <RecordForm label={`Notes on ${s.title}`} fields={NOTE_FIELDS} initial={{ pov: note.pov, time_label: note.time_label, purpose: note.purpose, notes: note.notes }}
                  onSave={v => { p.change(d => saveSceneNote(d, s.scene_id, v)); setEditing(null); }} onCancel={() => setEditing(null)} />
              : <>{has && <details><summary>Scene notes{!recordContextIsCurrent(w, note) ? ' · from an earlier version of your references' : ''}</summary>{authorOwns(w, key) && <Mine />}<p>{note.author_summary}</p><p>{note.notes}</p><p>{note.pov && `Point of view: ${note.pov}`} {note.time_label && `Time: ${note.time_label}`}</p><p>{note.purpose}</p></details>}
                <Suggestions document={w} target={key} change={p.change} />
                <RecordActions name={`on ${s.title}`} editLabel={has ? 'Edit notes' : 'Add notes'} onEdit={() => setEditing(key)} />
                <button type="button" className="link-button" onClick={() => p.onIndicate(`About scene "${s.title}" [scene_note:${s.scene_id}]: `)}>Clarify this scene in chat</button></>}
          </li>;
        })}</ol>
      </article>;
    })}</section>
    <DocumentationLibrary document={w} projectId={p.state.project.project_id} onIndicate={p.onIndicate} onAction={p.onReferenceAction} busy={p.referenceBusy} />
  </div>;
}
