/** How writing feels on the page: typewriter scrolling (the line being typed
 *  stays at a steady height), focus (everything but the current paragraph or
 *  sentence is dimmed) and the highlight that follows read-aloud. Decorations
 *  and scrolling only: never part of the document, the undo history or saved
 *  text. */
import { Extension } from '@tiptap/react';
import type { Editor } from '@tiptap/react';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export type FocusMode = 'off' | 'paragraph' | 'sentence';
export interface WritingFeel { typewriter: boolean; focus: FocusMode; /** Position inside the block being read aloud, or null. */ reading: number | null }
const key = new PluginKey<WritingFeel & { set: DecorationSet }>('writingFeel');
const OFF: WritingFeel = { typewriter: false, focus: 'off', reading: null };

/** The sentence around `offset` in a paragraph's text, as [from, to). Sentences
 *  end at . ! ? … (with any closing quotes or brackets) followed by a space. */
export function sentenceAround(text: string, offset: number): [number, number] {
  const ends: number[] = [];
  for (const m of text.matchAll(/[.!?…]+["'”’)\]]*(?=\s|$)/gu)) ends.push(m.index + m[0].length);
  let from = 0;
  for (const end of ends) {
    if (offset < end || (offset === end && end === text.length)) return [skip(text, from), end];
    from = end;
  }
  return [skip(text, from), text.length];
}
const skip = (text: string, at: number) => { while (at < text.length && /\s/.test(text[at])) at++; return at; };

function build(state: EditorState, feel: WritingFeel): DecorationSet {
  const out: Decoration[] = [];
  const { $head } = state.selection;
  if (feel.focus !== 'off' && $head.depth >= 1) {
    const start = $head.before(1), node = $head.node(1);
    if (feel.focus === 'paragraph' || !node.isTextblock) out.push(Decoration.node(start, start + node.nodeSize, { class: 'focus-here' }));
    else {
      const text = node.textBetween(0, node.content.size, '', '\n'), [from, to] = sentenceAround(text, $head.parentOffset);
      if (to > from) out.push(Decoration.inline(start + 1 + from, start + 1 + to, { class: 'focus-here' }));
    }
  }
  if (feel.reading !== null && feel.reading >= 0 && feel.reading <= state.doc.content.size) {
    const $at = state.doc.resolve(feel.reading);
    if ($at.depth >= 1) { const start = $at.before(1); out.push(Decoration.node(start, start + $at.node(1).nodeSize, { class: 'reading-now' })); }
  }
  return DecorationSet.create(state.doc, out);
}
function scroller(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowY; if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p; }
  return el.closest<HTMLElement>('.editor-content');
}

export const WritingFeelExtension = Extension.create({
  name: 'writingFeel',
  addProseMirrorPlugins() {
    return [new Plugin<WritingFeel & { set: DecorationSet }>({
      key,
      state: {
        init: (_config, state) => ({ ...OFF, set: build(state, OFF) }),
        apply(tr, value, _old, state) {
          const next = tr.getMeta(key) as Partial<WritingFeel> | undefined;
          const feel = next ? { typewriter: next.typewriter ?? value.typewriter, focus: next.focus ?? value.focus, reading: next.reading === undefined ? value.reading : next.reading } : value;
          if (!next && !tr.docChanged && !tr.selectionSet) return value;
          return { ...feel, set: build(state, feel) };
        },
      },
      props: {
        decorations: state => key.getState(state)?.set,
        attributes: (state): Record<string, string> => { const f = key.getState(state); return f && f.focus !== 'off' ? { 'data-focus': f.focus } : {}; },
      },
      view: () => ({
        update(view, prev) {
          const feel = key.getState(view.state);
          if (!feel?.typewriter || !view.hasFocus()) return;
          if (prev.selection.eq(view.state.selection) && prev.doc.eq(view.state.doc)) return;
          const box = scroller(view.dom); if (!box) return;
          try {
            const caret = view.coordsAtPos(view.state.selection.head), frame = box.getBoundingClientRect();
            // Keep the caret a little above the middle, where the eye rests.
            const delta = caret.top - (frame.top + frame.height * 0.42);
            if (Math.abs(delta) > 2) box.scrollTop += delta;
          } catch { /* the caret is not laid out yet */ }
        },
      }),
    })];
  },
});

export function setWritingFeel(editor: Editor | null, feel: Partial<WritingFeel>) {
  if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(key, feel).setMeta('addToHistory', false));
}
