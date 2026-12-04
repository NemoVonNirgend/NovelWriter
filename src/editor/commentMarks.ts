/** Highlights for the author's own comments in the open scene. Decorations
 *  only: never part of the document, the undo history or saved text. */
import { Extension } from '@tiptap/react';
import type { Editor } from '@tiptap/react';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { AuthorComment } from '../domain/authorComments';
import { locateComment } from '../domain/authorComments';

const key = new PluginKey<{ comments: AuthorComment[]; set: DecorationSet }>('authorComments');

function build(doc: import('@tiptap/pm/model').Node, comments: AuthorComment[]): DecorationSet {
  if (!comments.length) return DecorationSet.empty;
  const out: Decoration[] = [];
  doc.forEach((node, offset) => {
    if (!node.isTextblock) return;
    const mine = comments.filter(c => c.block_id === node.attrs.id);
    if (!mine.length) return;
    const text = node.textBetween(0, node.content.size, '', '\n');
    for (const c of mine) {
      const at = locateComment(c, text); if (!at) continue;
      out.push(Decoration.inline(offset + 1 + at.from, offset + 1 + at.to, { class: c.kind === 'fix' ? 'author-comment author-fix' : 'author-comment', title: c.text || 'Fix later', 'data-comment': c.id }));
    }
  });
  return DecorationSet.create(doc, out);
}

export const CommentMarks = Extension.create({
  name: 'authorComments',
  addProseMirrorPlugins() {
    return [new Plugin({
      key,
      state: {
        init: () => ({ comments: [] as AuthorComment[], set: DecorationSet.empty }),
        apply(tr, value, _old, state) {
          const next = tr.getMeta(key) as AuthorComment[] | undefined;
          if (next) return { comments: next, set: build(state.doc, next) };
          return tr.docChanged ? { comments: value.comments, set: build(state.doc, value.comments) } : value;
        },
      },
      props: { decorations: state => key.getState(state)?.set },
    })];
  },
});

/** Tell the editor which comments belong to the open scene. */
export function showComments(editor: Editor | null, comments: AuthorComment[]) {
  if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(key, comments).setMeta('addToHistory', false));
}
