/** The author's own comments on the manuscript: a note on a passage, or a
 *  "fix later" marker. They live with the book's notes, never inside the
 *  prose, are never sent to an AI on their own, and are not exported with the
 *  manuscript. Each remembers the words it was attached to so it can be found
 *  again after the paragraph is edited. */
import type { AuthorWorkspace } from './workspace';

export interface AuthorComment {
  id: string;
  scene_id: string;
  block_id: string;
  /** The commented words and a little of what surrounded them. */
  quote: string; prefix: string; suffix: string;
  text: string;
  kind: 'comment' | 'fix';
  status: 'open' | 'done';
  created_at: number;
}
export const MAX_AUTHOR_COMMENTS = 2000;
export const MAX_QUOTE = 500;
const CONTEXT = 24;
const clean = (s: string, max: number) => s.replaceAll('\0', '').slice(0, max);

/** Where the commented words are now inside their paragraph, or null when
 *  they have been rewritten away. Context settles a repeated phrase; without
 *  matching context a single remaining occurrence is still accepted. */
export function locateComment(c: Pick<AuthorComment, 'quote' | 'prefix' | 'suffix'>, blockText: string): { from: number; to: number } | null {
  if (!c.quote) return null;
  const hits: number[] = [];
  for (let i = blockText.indexOf(c.quote); i >= 0; i = blockText.indexOf(c.quote, i + 1)) hits.push(i);
  const exact = hits.filter(i => blockText.slice(0, i).endsWith(c.prefix) && blockText.slice(i + c.quote.length).startsWith(c.suffix));
  const at = exact.length === 1 ? exact[0] : hits.length === 1 ? hits[0] : null;
  return at === null ? null : { from: at, to: at + c.quote.length };
}

export interface CommentTarget { scene_id: string; block_id: string; block_text: string; from: number; to: number }
/** Attach a comment to a stretch of one paragraph. */
export function addAuthorComment(w: AuthorWorkspace, target: CommentTarget, text: string, kind: AuthorComment['kind']): string {
  const note = clean(text, 12_000).trim();
  if (!note && kind === 'comment') throw new Error('Write the comment first.');
  const from = Math.max(0, Math.min(target.from, target.block_text.length)), to = Math.max(from, Math.min(target.to, target.block_text.length, from + MAX_QUOTE));
  if (to === from) throw new Error('Select the words the comment is about.');
  const list = w.documentation.author_comments ??= [];
  if (list.length >= MAX_AUTHOR_COMMENTS) throw new Error('This book has reached its limit of comments. Delete finished ones first.');
  const comment: AuthorComment = { id: crypto.randomUUID(), scene_id: target.scene_id, block_id: target.block_id, quote: target.block_text.slice(from, to),
    prefix: target.block_text.slice(Math.max(0, from - CONTEXT), from), suffix: target.block_text.slice(to, to + CONTEXT), text: note, kind, status: 'open', created_at: Date.now() };
  list.push(comment);
  return comment.id;
}
export function editAuthorComment(w: AuthorWorkspace, id: string, text: string, kind: AuthorComment['kind']): void {
  const c = w.documentation.author_comments?.find(x => x.id === id); if (!c) return;
  const note = clean(text, 12_000).trim();
  if (!note && kind === 'comment') throw new Error('Write the comment first.');
  c.text = note; c.kind = kind;
}
export function setAuthorCommentStatus(w: AuthorWorkspace, id: string, status: AuthorComment['status']): void {
  const c = w.documentation.author_comments?.find(x => x.id === id); if (c) c.status = status;
}
export function removeAuthorComment(w: AuthorWorkspace, id: string): void {
  if (w.documentation.author_comments) w.documentation.author_comments = w.documentation.author_comments.filter(c => c.id !== id);
}
