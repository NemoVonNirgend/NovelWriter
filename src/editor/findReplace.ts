/** Find and replace within the open scene.
 *  Matches are highlighted with decorations (never part of the document, the
 *  undo history or saved text). Replacing is an ordinary author edit: one
 *  transaction, reversed by Undo, saved like typing. */
import { Extension } from '@tiptap/react';
import type { Editor } from '@tiptap/react';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorState } from '@tiptap/pm/state';
import type { Node as ProseNode } from '@tiptap/pm/model';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export interface FindOptions { query: string; caseSensitive: boolean; wholeWord: boolean }
export interface FindMatch { from: number; to: number }
interface FindState extends FindOptions { matches: FindMatch[]; current: number }

const EMPTY: FindState = { query: '', caseSensitive: false, wholeWord: false, matches: [], current: -1 };
export const findKey = new PluginKey<FindState>('findReplace');
type FindMeta = { options: FindOptions; near?: number } | { current: number };

const wordCharacter = (c: string | undefined) => !!c && /[\p{L}\p{M}\p{N}_'’]/u.test(c);

/** Every occurrence in document order. A match never spans two paragraphs. */
export function findMatches(doc: ProseNode, options: FindOptions): FindMatch[] {
  const needle = options.caseSensitive ? options.query : options.query.toLocaleLowerCase();
  if (!needle) return [];
  const matches: FindMatch[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    // One placeholder character per non-text leaf (a hard break) keeps string
    // offsets equal to document offsets inside the block.
    const raw = node.textBetween(0, node.content.size, undefined, '￼');
    const text = options.caseSensitive ? raw : raw.toLocaleLowerCase();
    // Lower-casing can change a string's length in rare scripts; skip such a
    // block rather than highlight or replace the wrong characters.
    if (text.length !== raw.length) return false;
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) {
      const end = at + needle.length;
      if (options.wholeWord && (wordCharacter(raw[at - 1]) || wordCharacter(raw[end]))) continue;
      matches.push({ from: pos + 1 + at, to: pos + 1 + end });
    }
    return false;
  });
  return matches;
}

function compute(doc: ProseNode, options: FindOptions, near: number, previous = -1): FindState {
  const matches = findMatches(doc, options);
  if (!matches.length) return { ...options, matches, current: -1 };
  const after = matches.findIndex(m => m.from >= near);
  return { ...options, matches, current: after >= 0 ? after : previous >= 0 ? Math.min(previous, matches.length - 1) : 0 };
}

export const FindReplace = Extension.create({
  name: 'findReplace',
  addProseMirrorPlugins() {
    return [new Plugin<FindState>({
      key: findKey,
      state: {
        init: () => EMPTY,
        apply(tr, value, _old, state) {
          const meta = tr.getMeta(findKey) as FindMeta | undefined;
          if (meta && 'options' in meta) return compute(state.doc, meta.options, meta.near ?? state.selection.from);
          if (meta) return { ...value, current: meta.current };
          if (!tr.docChanged || !value.query) return value;
          // Keep the place: the next match at or after where the current one was.
          const anchor = value.current >= 0 ? tr.mapping.map(value.matches[value.current].from) : 0;
          return compute(state.doc, value, anchor, value.current);
        },
      },
      props: {
        decorations(state: EditorState) {
          const found = findKey.getState(state);
          if (!found?.matches.length) return DecorationSet.empty;
          return DecorationSet.create(state.doc, found.matches.map((m, i) =>
            Decoration.inline(m.from, m.to, { class: i === found.current ? 'find-match find-current' : 'find-match' })));
        },
      },
    })];
  },
});

export function findState(editor: Editor): FindState { return findKey.getState(editor.state) ?? EMPTY; }

/** Start, change or clear (empty query) the search. */
export function setFind(editor: Editor, options: FindOptions) {
  editor.view.dispatch(editor.state.tr.setMeta(findKey, { options } satisfies FindMeta));
}

function revealCurrent(editor: Editor) {
  requestAnimationFrame(() => { if (!editor.isDestroyed) editor.view.dom.querySelector('.find-current')?.scrollIntoView({ block: 'center' }); });
}

/** Move to the next (1) or previous (-1) match, wrapping around. The caret is
 *  left alone so the search box keeps focus. */
export function stepFind(editor: Editor, direction: 1 | -1) {
  const found = findState(editor);
  if (!found.matches.length) return;
  const current = (found.current + direction + found.matches.length) % found.matches.length;
  editor.view.dispatch(editor.state.tr.setMeta(findKey, { current } satisfies FindMeta));
  revealCurrent(editor);
}
export { revealCurrent };

/** Replace the current match and move on. Returns how many were replaced. */
export function replaceCurrent(editor: Editor, replacement: string): number {
  const found = findState(editor);
  const match = found.matches[found.current];
  if (!match || !editor.isEditable || editor.view.composing) return 0;
  const tr = editor.state.tr;
  if (replacement) tr.insertText(replacement, match.from, match.to); else tr.delete(match.from, match.to);
  editor.view.dispatch(tr);
  revealCurrent(editor);
  return 1;
}

/** Replace every match in this scene as ONE undoable step. */
export function replaceAll(editor: Editor, replacement: string): number {
  const found = findState(editor);
  if (!found.matches.length || !editor.isEditable || editor.view.composing) return 0;
  const tr = editor.state.tr;
  for (const match of [...found.matches].reverse()) {
    if (replacement) tr.insertText(replacement, match.from, match.to); else tr.delete(match.from, match.to);
  }
  editor.view.dispatch(tr);
  return found.matches.length;
}

/** Close the search: drop the highlights and put the caret on the last match. */
export function endFind(editor: Editor) {
  const found = findState(editor);
  const match = found.matches[found.current];
  setFind(editor, { query: '', caseSensitive: found.caseSensitive, wholeWord: found.wholeWord });
  if (match) editor.chain().focus().setTextSelection({ from: match.from, to: match.to }).scrollIntoView().run();
  else editor.commands.focus();
}
