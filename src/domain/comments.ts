/** The Comments panel's content: what has been marked for the author's attention.
 *
 * Three kinds. The author's own comments and "fix later" markers. Story issues are the assistant's stored notes about the story
 * itself (continuity, development, pacing). Wording comments are places where
 * the text uses a word or phrase from the AI-sounding wording watchlist; they
 * are found on this computer, across every saved scene, without any AI request.
 * Spelling and grammar are deliberately not comments. */
import { blocksFromDoc, parseDoc } from './editorProjection';
import type { ProjectState } from './types';
import type { AuthorWorkspace, EditorialFinding } from './workspace';
import type { ProofPreferences } from './proofPreferences';
import type { AuthorComment } from './authorComments';
import { perceptionSuppressed } from './proofPreferences';
import { checkBlockIssues, sceneContext } from '../proofreading/check';
import { nameVariants, storyNames } from './storyNames';
import type { NameVariant } from './storyNames';

export interface WordingOccurrence {
  scene_id: string; block_id: string;
  /** UTF-16 offsets inside the block's text. */
  from: number; to: number;
  /** The matched text with a little of the sentence around it. */
  before: string; text: string; after: string;
}
export interface WordingGroup {
  /** Stable identity of the word or phrase (the checker's own key). */
  key: string;
  /** The word or phrase as written the first time it was found. */
  label: string;
  message: string;
  occurrences: WordingOccurrence[];
}
export type CommentScope = { kind: 'book' } | { kind: 'chapter'; chapter_id: string } | { kind: 'scene'; scene_id: string };

const WATCHLIST = new Set(['watch-word', 'watch-phrase', 'custom']);
const CONTEXT = 48;

/** Watchlist wording in saved scenes, grouped by word or phrase, in book order.
 *  Rare-word and spelling/grammar marks are not included, nor is wording the
 *  author has allowed for this book or a rule they switched off. */
export function wordingComments(state: Pick<ProjectState, 'chapters' | 'scenes'>, preferences: ProofPreferences, scope: CommentScope = { kind: 'book' }): WordingGroup[] {
  const chapterOrder = new Map(state.chapters.filter(c => !c.deleted).map(c => [c.chapter_id, c.order_index]));
  const scenes = state.scenes
    .filter(s => !s.deleted && s.head_json && chapterOrder.has(s.chapter_id))
    .filter(s => scope.kind === 'book' || (scope.kind === 'chapter' ? s.chapter_id === scope.chapter_id : s.scene_id === scope.scene_id))
    .sort((a, b) => chapterOrder.get(a.chapter_id)! - chapterOrder.get(b.chapter_id)! || a.order_index - b.order_index);
  const groups = new Map<string, WordingGroup>();
  for (const scene of scenes) {
    const doc = parseDoc(scene.head_json); if (!doc) continue;
    const blocks = blocksFromDoc(doc);
    const { counts } = sceneContext(blocks.map(b => b.text));
    // No dictionary and no common-word list: only the watchlist can match.
    // Exceptions are applied AFTER overlaps are settled (below), so wording the
    // author allowed still covers a watchlist word inside it.
    const ctx = { speller: null, common: null, known: new Set<string>(), counts, ignored: new Set<string>(), preferences: { ...preferences, perception_exceptions: [], disabled_watch_rules: [] } };
    for (const block of blocks) {
      if (!block.uid) continue;
      // A watchlist word inside a watchlist phrase ("testament" in "a testament
      // to") is one comment, not two: the longest match wins.
      const found = checkBlockIssues(block.text, ctx, { spelling: false, grammar: false, unusual: true })
        .filter(i => i.advisory && WATCHLIST.has(i.advisory)).sort((a, b) => (b.to - b.from) - (a.to - a.from) || a.from - b.from);
      const kept: typeof found = [];
      for (const issue of found) if (!kept.some(k => k.from <= issue.from && issue.to <= k.to)) kept.push(issue);
      for (const issue of kept.sort((a, b) => a.from - b.from)) {
        if (perceptionSuppressed(preferences, issue.term ?? block.text.slice(issue.from, issue.to), issue.rule ?? issue.key)) continue;
        const text = block.text.slice(issue.from, issue.to);
        const group = groups.get(issue.key) ?? { key: issue.key, label: text.toLowerCase(), message: issue.message.replace(/ Used \d+ times in this scene\.$/, ''), occurrences: [] };
        group.occurrences.push({ scene_id: scene.scene_id, block_id: block.uid, from: issue.from, to: issue.to, text,
          before: block.text.slice(Math.max(0, issue.from - CONTEXT), issue.from), after: block.text.slice(issue.to, issue.to + CONTEXT) });
        groups.set(issue.key, group);
      }
    }
  }
  return [...groups.values()].sort((a, b) => b.occurrences.length - a.occurrences.length || a.label.localeCompare(b.label));
}

/** Scenes a story issue is about: the ones it names and the ones it quotes. */
export function findingScenes(f: EditorialFinding): string[] {
  return [...new Set([...f.affected_scene_ids, ...f.sources.map(a => a.scene_id)])];
}
export function storyIssues(w: Pick<AuthorWorkspace, 'findings'>, state: Pick<ProjectState, 'scenes'>, scope: CommentScope = { kind: 'book' }, includeSettled = false): EditorialFinding[] {
  const inScope = (sceneId: string) => scope.kind === 'book' || (scope.kind === 'scene' ? sceneId === scope.scene_id : state.scenes.some(s => s.scene_id === sceneId && s.chapter_id === scope.chapter_id));
  return w.findings.filter(f => (includeSettled || f.status === 'open') && (scope.kind === 'book' || findingScenes(f).some(inScope)));
}
/** The author's own comments, open ones by default, in the given scope. */
export function ownComments(w: Pick<AuthorWorkspace, 'documentation'>, state: Pick<ProjectState, 'scenes'>, scope: CommentScope = { kind: 'book' }, includeDone = false): AuthorComment[] {
  const live = new Map(state.scenes.filter(s => !s.deleted).map(s => [s.scene_id, s]));
  return (w.documentation.author_comments ?? []).filter(c => {
    const scene = live.get(c.scene_id);
    return !!scene && (includeDone || c.status === 'open') && (scope.kind === 'book' || (scope.kind === 'scene' ? scene.scene_id === scope.scene_id : scene.chapter_id === scope.chapter_id));
  });
}
/** Names that look like slips of a commoner name, minus pairs the author has
 *  said are different people (kept with the book's allowed wording). */
export function nameComments(w: Pick<AuthorWorkspace, 'documentation' | 'entity_profiles'>, state: Pick<ProjectState, 'chapters' | 'scenes' | 'entities' | 'facts'>, preferences: ProofPreferences, scope: CommentScope = { kind: 'book' }): NameVariant[] {
  const dismissed = new Set(preferences.perception_exceptions.filter(x => x.startsWith('names: ')));
  return nameVariants(state, storyNames(state, w), dismissed, scope);
}
/** How many things are waiting across the whole book (the number on the tab). */
export function commentCount(w: Pick<AuthorWorkspace, 'findings' | 'documentation' | 'entity_profiles'>, state: Pick<ProjectState, 'chapters' | 'scenes' | 'entities' | 'facts'>, preferences: ProofPreferences, wording: boolean): number {
  return storyIssues(w, state).length + ownComments(w, state).length + nameComments(w, state, preferences).length + (wording ? wordingComments(state, preferences).length : 0);
}
