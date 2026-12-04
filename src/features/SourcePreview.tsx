// Source preview overlay (C04): shows an evidence anchor against a SEPARATED
// view model — what the CURRENT manuscript says, which document is displayed
// and why, and the located span inside it. A historical snapshot is always
// labeled historical; it can never claim present manuscript support. The
// overlay reads committed state only, so the writing surface (unsaved draft,
// cursor, scroll) is never disturbed by inspecting evidence. Opening the scene
// for EDITING is a separate author action through the transition controller.

import { useEffect, useState } from 'react';
import type { Repository } from '../adapters/repository';
import { buildSourceView, buildSupportView } from '../domain/sourceView';
import type { SourceView } from '../domain/sourceView';
import type { EvidenceAnchor, FactSupport } from '../domain/types';

export type PreviewRequest =
  | { kind: 'anchor'; anchor: EvidenceAnchor }
  | { kind: 'support'; support: FactSupport }
  | { kind: 'snippet'; sceneId: string; snippet: string };

export interface EditorFocus {
  blockId: string;
  start: number;
  end: number;
}

/** Honest labels per currentMatch — the verdict is about the CURRENT text. */
const CURRENT_MATCH_TEXT: Record<SourceView['currentMatch'], string> = {
  exact: 'Current text contains this passage exactly.',
  relocated: 'Current text still contains this passage, in a moved location.',
  ambiguous: `This quote now matches multiple places in the current text (${'{n}'} found). The original location is not re-chosen by guesswork.`,
  changed: 'This passage no longer appears in the current text.',
  removed: 'The scene containing this passage was removed from the manuscript.',
};

/** Honest labels per displayed document — what you are READING and why. */
function displayedText(view: SourceView): string {
  switch (view.displayed.kind) {
    case 'current':
      return `Showing the current committed revision (r${view.displayed.revision}).`;
    case 'snapshot':
      return `Showing a HISTORICAL snapshot (r${view.displayed.revision}) — ${
        view.displayed.reason === 'removed'
          ? 'the scene no longer exists in the manuscript'
          : view.displayed.reason === 'ambiguous'
            ? 'the quote is ambiguous in the current text'
            : 'the passage changed after this evidence was extracted'
      }. This is not current manuscript support.`;
    case 'unavailable':
      return `No document available: ${view.displayed.reason}.`;
  }
}

export function SourcePreview({ request, repo, scenes, onClose, onOpenForEditing }: {
  request: PreviewRequest;
  repo: Repository;
  scenes: import('../domain/types').Scene[];
  onClose: () => void;
  /** C04: opening the scene for editing is a deliberate author action routed
   *  through the transition controller — never implicit from inspection. */
  onOpenForEditing: (sceneId: string, focus: EditorFocus | null) => void;
}) {
  const [view, setView] = useState<SourceView | null>(null);

  useEffect(() => {
    let alive = true;
    if (request.kind === 'anchor') {
      void buildSourceView(repo, request.anchor, scenes).then((v) => alive && setView(v));
    } else if (request.kind === 'support') {
      void buildSupportView(repo, request.support, scenes).then((v) => alive && setView(v));
    } else {
      setView(null); // snippet previews render inline below
    }
    return () => { alive = false; };
  }, [repo, request, scenes]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const sceneTitle = view?.scene ? `Scene: ${view.scene.title}` : 'Source preview';

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label="Source preview">
      <div className="overlay-card">
        <div className="overlay-header">
          <strong>
            {request.kind === 'snippet'
              ? `Scene: ${scenes.find((s) => s.scene_id === request.sceneId)?.title ?? request.sceneId}`
              : request.kind === 'support'
                ? `Evidence support: ${request.support.scene_id} r${request.support.scene_revision}`
                : sceneTitle}
          </strong>
          <div>
            {view?.scene && !view.scene.deleted && (
              <button
                type="button"
                className="open-for-editing"
                onClick={() => {
                  // Focus where the passage lives NOW (current text); when only
                  // a snapshot could be located, editing opens without a focus.
                  onOpenForEditing(view.scene!.scene_id, view.currentLocation);
                }}
              >
                Open this scene for editing…
              </button>
            )}
            <button type="button" onClick={onClose} autoFocus>Return to writing (Esc)</button>
          </div>
        </div>
        {view && request.kind !== 'snippet' && (
          <div className="preview-status">
            <p className={`status-${view.currentMatch}`} data-testid="current-match">
              {CURRENT_MATCH_TEXT[view.currentMatch].replace('{n}', String(view.ambiguityCount))}
            </p>
            <p className={`displayed-${view.displayed.kind}`} data-testid="displayed-doc">
              {displayedText(view)}
              {view.located
                ? ' A located quotation is not proof that the derived claim still holds.'
                : ''}
            </p>
          </div>
        )}
        <div className="preview-text">
          {request.kind === 'snippet' ? (
            <p>{request.snippet}</p>
          ) : (
            (view?.blocks ?? []).map((block) => (
              <p key={block.uid} data-block-id={block.uid}>
                {block.highlight ? (
                  <>
                    {block.text.slice(0, block.highlight[0])}
                    <mark>{block.text.slice(block.highlight[0], block.highlight[1])}</mark>
                    {block.text.slice(block.highlight[1])}
                  </>
                ) : (
                  block.text || '\u00A0'
                )}
              </p>
            ))
          )}
          {request.kind !== 'snippet' && (!view || view.blocks.length === 0) && (
            <p className="muted">No text available for this passage.</p>
          )}
        </div>
      </div>
    </div>
  );
}
