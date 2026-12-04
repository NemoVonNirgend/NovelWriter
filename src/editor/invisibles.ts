/** View → Show non-printing characters: spaces, non-breaking spaces, tabs,
 *  line breaks and paragraph ends become visible. Decorations only: never part
 *  of the document, the undo history or saved text. */
import { Extension } from '@tiptap/react';
import type { Editor } from '@tiptap/react';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export const invisiblesKey = new PluginKey<DecorationSet>('invisibles');
const KIND: Record<string, string> = { ' ': 'inv-space', ' ': 'inv-nbsp', '\t': 'inv-tab' };
const mark = (symbol: string) => () => { const el = document.createElement('span'); el.className = 'inv-mark'; el.textContent = symbol; el.setAttribute('aria-hidden', 'true'); return el; };

export const Invisibles = Extension.create<{ enabled: () => boolean }>({
  name: 'invisibles',
  addOptions() { return { enabled: () => false }; },
  addProseMirrorPlugins() {
    const enabled = this.options.enabled;
    const build = (doc: import('@tiptap/pm/model').Node) => {
      if (!enabled()) return DecorationSet.empty;
      const out: Decoration[] = [];
      doc.descendants((node, pos) => {
        if (node.isText && node.text) {
          for (let i = 0; i < node.text.length; i++) { const cls = KIND[node.text[i]]; if (cls) out.push(Decoration.inline(pos + i, pos + i + 1, { class: cls })); }
        } else if (node.type.name === 'hardBreak') out.push(Decoration.widget(pos, mark('↵'), { side: -1, key: `br:${pos}` }));
        else if (node.isTextblock) out.push(Decoration.widget(pos + node.nodeSize - 1, mark('¶'), { side: 1, key: `end:${pos}` }));
        return true;
      });
      return DecorationSet.create(doc, out);
    };
    return [new Plugin<DecorationSet>({
      key: invisiblesKey,
      state: { init: (_, state) => build(state.doc), apply: (tr, set, _old, state) => tr.docChanged || tr.getMeta(invisiblesKey) ? build(state.doc) : set },
      props: { decorations: state => invisiblesKey.getState(state) },
    })];
  },
});

/** Call after the setting changes so the marks appear or disappear at once. */
export function refreshInvisibles(editor: Editor | null) {
  if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(invisiblesKey, true).setMeta('addToHistory', false));
}
