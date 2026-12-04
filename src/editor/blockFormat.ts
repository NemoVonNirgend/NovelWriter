/** Paragraph-level formatting a novel uses: centred or right-aligned text
 *  (signs, letters, verse, datelines) and block quotes (letters, epigraphs).
 *
 *  Both are optional attributes on the existing flat blocks, not new node
 *  types: `align` on a paragraph or heading, `quote` on a paragraph. The
 *  document stays "doc > (paragraph | heading)", so block identity, source
 *  links, split/merge and chapter boundaries are untouched. Consecutive quoted
 *  paragraphs read, and export, as one quotation.
 *
 *  A block without these has no such keys in its saved form (see
 *  `plainDocJson`), so documents that never use them are byte-for-byte what
 *  they were before this existed. */
import { Extension } from '@tiptap/react';
import type { Editor } from '@tiptap/react';
import type { Node as ProseNode } from '@tiptap/pm/model';
import type { TiptapNode } from '../domain/editorProjection';

export type Align = 'center' | 'right';
const ALIGNABLE = ['paragraph', 'heading'];

declare module '@tiptap/react' {
  interface Commands<ReturnType> {
    blockFormat: {
      /** Align the selected blocks; null returns them to the left. */
      setBlockAlign: (align: Align | null) => ReturnType;
      toggleBlockQuote: () => ReturnType;
    };
  }
}

export const BlockFormat = Extension.create({
  name: 'blockFormat',
  addGlobalAttributes() {
    return [
      { types: ALIGNABLE, attributes: { align: {
        default: null,
        parseHTML: el => { const a = el.getAttribute('data-align') || el.style.textAlign; return a === 'center' || a === 'right' ? a : null; },
        renderHTML: attrs => attrs.align ? { 'data-align': attrs.align, style: `text-align: ${attrs.align}` } : {},
      } } },
      { types: ['paragraph'], attributes: { quote: {
        default: false,
        parseHTML: el => el.hasAttribute('data-quote') || el.parentElement?.tagName === 'BLOCKQUOTE',
        renderHTML: attrs => attrs.quote ? { 'data-quote': '' } : {},
      } } },
    ];
  },
  addCommands() {
    return {
      setBlockAlign: align => ({ commands }) => ALIGNABLE.map(type => commands.updateAttributes(type, { align })).some(Boolean),
      toggleBlockQuote: () => ({ editor, commands }) => commands.updateAttributes('paragraph', { quote: !editor.isActive('paragraph', { quote: true }) }),
    };
  },
  addKeyboardShortcuts() {
    return {
      'Mod-Shift-e': () => this.editor.commands.setBlockAlign(this.editor.isActive({ align: 'center' }) ? null : 'center'),
      'Mod-Shift-l': () => this.editor.commands.setBlockAlign(null),
      'Mod-Shift-r': () => this.editor.commands.setBlockAlign(this.editor.isActive({ align: 'right' }) ? null : 'right'),
    };
  },
});

/** Remove the attributes of unformatted blocks from a serialised document. */
export function stripBlockDefaults<T extends TiptapNode>(doc: T): T {
  for (const block of doc.content ?? []) {
    const attrs = block.attrs as Record<string, unknown> | undefined;
    if (!attrs) continue;
    if (attrs.align === null || attrs.align === undefined) delete attrs.align;
    if (attrs.quote === false || attrs.quote === null || attrs.quote === undefined) delete attrs.quote;
  }
  return doc;
}
/** The document as it is saved and compared: no keys for unused formatting. */
export function plainDocJson(doc: ProseNode): TiptapNode {
  return stripBlockDefaults(doc.toJSON() as TiptapNode);
}
/** Make `editor.getJSON()` return the saved form everywhere it is called
 *  (saving, comparing with the saved scene, chapter boundaries, proofreading). */
export function usePlainJson(editor: Editor | null): void {
  const patched = editor as (Editor & { __plainJson?: true }) | null;
  if (!patched || patched.__plainJson) return;
  patched.__plainJson = true;
  patched.getJSON = () => plainDocJson(patched.state.doc) as ReturnType<Editor['getJSON']>;
}
