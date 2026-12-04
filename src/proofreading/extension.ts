/** Proofreading underlines as ProseMirror decorations. Decorations never change
 *  the document, never enter undo history and are never saved. */
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { ProofIssue } from './types';
import { plainDocJson } from '../editor/blockFormat';

export const proofKey = new PluginKey<DecorationSet>('proofreading');
/** An issue at absolute document positions. */
export type PlacedIssue = ProofIssue & { pos: number; end: number; documentJson: string; original: string };

export interface ProofreadingOptions { onActivate: (issue: PlacedIssue | null) => void }

export const Proofreading = Extension.create<ProofreadingOptions>({
  name: 'proofreading',
  addOptions() { return { onActivate: () => undefined }; },
  addProseMirrorPlugins() {
    const options = this.options;
    return [new Plugin<DecorationSet>({
      key: proofKey,
      state: {
        init: () => DecorationSet.empty,
        apply(tr, set) {
          const next = tr.getMeta(proofKey) as DecorationSet | undefined;
          return next ?? (tr.docChanged ? DecorationSet.empty : set);
        },
      },
      props: {
        decorations: (state: EditorState) => proofKey.getState(state),
        handleClick(view, pos) {
          const set = proofKey.getState(view.state);
          const hit = set?.find(pos, pos).find(d => d.from <= pos && pos <= d.to);
          options.onActivate(hit ? { ...(hit.spec.issue as ProofIssue), pos: hit.from, end: hit.to, documentJson: JSON.stringify(plainDocJson(view.state.doc)), original: view.state.doc.textBetween(hit.from,hit.to,'','\n') } : null);
          return false; // the caret still moves normally
        },
      },
    })];
  },
});

export function decorationsFor(state: EditorState, issues: Array<{ pos: number; issue: ProofIssue }>): DecorationSet {
  const decorations = issues.map(({ pos, issue }) => Decoration.inline(pos + issue.from, pos + issue.to,
    { class: `pf-${issue.kind}`, 'data-proof': issue.kind }, { issue, inclusiveStart: false, inclusiveEnd: false }));
  return DecorationSet.create(state.doc, decorations);
}
