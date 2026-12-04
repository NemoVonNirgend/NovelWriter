/** Format-menu operations that are more than a single toggle. All of them are
 *  ordinary author edits: one transaction each, reversed by Undo. */
import type { Editor } from '@tiptap/react';
import { closeHistory } from '@tiptap/pm/history';

export type CaseMode = 'upper' | 'lower' | 'title';
const LETTER = /[\p{L}\p{M}\p{N}’']/u;

/** Change letter case without ever changing the text's length, so positions,
 *  styling and block identity are untouched (a character whose other case is
 *  longer, like "ß", is left as it is). `previous` is the character before
 *  the text, for deciding whether its first letter starts a word. */
export function recase(text: string, mode: CaseMode, previous = ''): string {
  let out = '', before = previous;
  for (const ch of text) {
    const wordStart = !LETTER.test(before);
    const want = mode === 'upper' ? ch.toLocaleUpperCase() : mode === 'lower' ? ch.toLocaleLowerCase() : wordStart ? ch.toLocaleUpperCase() : ch.toLocaleLowerCase();
    out += want.length === ch.length ? want : ch;
    before = ch;
  }
  return out;
}

/** Recase the selection, keeping bold, italic and other styling exactly where it was. */
export function changeCase(editor: Editor, mode: CaseMode): boolean {
  const { from, to, empty } = editor.state.selection;
  if (empty || !editor.isEditable || editor.view.composing) return false;
  const { doc, schema } = editor.state, tr = editor.state.tr;
  const pieces: Array<{ from: number; to: number; text: string; marks: readonly import('@tiptap/pm/model').Mark[] }> = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText || !node.text) return;
    const start = Math.max(from, pos), end = Math.min(to, pos + node.nodeSize);
    const previous = start > pos ? node.text[start - pos - 1] : doc.textBetween(Math.max(0, start - 1), start, '\n', '\n');
    pieces.push({ from: start, to: end, text: recase(node.text.slice(start - pos, end - pos), mode, previous), marks: node.marks });
  });
  for (const piece of pieces.reverse()) tr.replaceWith(piece.from, piece.to, schema.text(piece.text, piece.marks));
  if (!tr.docChanged) return false;
  // Its own Undo step, even right after typing or another format change.
  editor.view.dispatch(closeHistory(tr));
  editor.chain().focus().setTextSelection({ from, to }).run();
  return true;
}

/** Remove bold, italic, underline, strikethrough and code from the selection. */
export function clearFormatting(editor: Editor): boolean {
  if (editor.state.selection.empty) return false;
  return editor.chain().focus().unsetAllMarks().run();
}
