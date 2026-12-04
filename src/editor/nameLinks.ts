/** Known names in the open scene point at their story record: hover shows what
 *  is recorded, Ctrl/Cmd+click opens it. Decorations only: never part of the
 *  document, the undo history or saved text. */
import { Extension } from '@tiptap/react';
import type { Editor } from '@tiptap/react';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { findNames } from '../domain/storyNames';
import type { StoryName } from '../domain/storyNames';

interface LinkState { names: StoryName[]; open: ((name: StoryName) => void) | null; set: DecorationSet }
const key = new PluginKey<LinkState>('storyNameLinks');
const MOD = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';

function build(doc: import('@tiptap/pm/model').Node, names: StoryName[]): DecorationSet {
  if (!names.length) return DecorationSet.empty;
  const out: Decoration[] = [];
  doc.forEach((node, offset) => {
    if (!node.isTextblock || !node.content.size) return;
    // Hard breaks count as one character, exactly as positions do.
    const text = node.textBetween(0, node.content.size, '', '\n');
    for (const m of findNames(text, names))
      out.push(Decoration.inline(offset + 1 + m.from, offset + 1 + m.to, { class: 'story-name', 'data-record': m.name.key,
        title: `${m.name.label} · ${m.name.kind}${m.name.summary ? `\n${m.name.summary}` : ''}\n${MOD}+click to open the record` }, { record: m.name.key }));
  });
  return DecorationSet.create(doc, out);
}

export const NameLinks = Extension.create({
  name: 'storyNameLinks',
  addProseMirrorPlugins() {
    return [new Plugin<LinkState>({
      key,
      state: {
        init: () => ({ names: [], open: null, set: DecorationSet.empty }),
        apply(tr, value, _old, state) {
          const next = tr.getMeta(key) as Pick<LinkState, 'names' | 'open'> | undefined;
          if (next) return { ...next, set: build(state.doc, next.names) };
          return tr.docChanged ? { ...value, set: build(state.doc, value.names) } : value;
        },
      },
      props: {
        decorations: state => key.getState(state)?.set,
        handleClick(view, pos, event) {
          if (!(event.ctrlKey || event.metaKey)) return false;
          const state = key.getState(view.state); if (!state?.open) return false;
          const hit = state.set.find(pos, pos)[0]; if (!hit) return false;
          const record = state.names.find(n => n.key === (hit.spec as { record?: string }).record);
          if (!record) return false;
          event.preventDefault(); state.open(record); return true;
        },
      },
    })];
  },
});

/** Tell the editor which names to link (an empty list switches links off). */
export function showNameLinks(editor: Editor | null, names: StoryName[], open: (name: StoryName) => void) {
  if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(key, { names, open }).setMeta('addToHistory', false));
}
