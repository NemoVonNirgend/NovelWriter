// Deterministic mock fixture provider. It has extraction output ONLY for the
// handoff demo scenes (keyed by committed content hash) and visibly declines
// everything else. It must never pretend its fixture output is a general AI
// analysis of arbitrary text (F05, START_HERE).

import manuscript from '../../reference/handoff/fixtures/core_manuscript.json';
import type { ExtractionResult } from '../domain/types';
import type { AnalysisProvider, ProviderReply } from './provider';

/** Fixture extraction content, without job-bound fields (filled per run). */
interface FixtureEntry {
  summary: string;
  summary_evidence: ExtractionResult['summary_evidence'];
  entities: ExtractionResult['entities'];
  facts: ExtractionResult['facts'];
  beats: ExtractionResult['beats'];
}

// scene-arrival output follows fixtures/extraction.valid.json verbatim;
// the other three scenes carry hand-authored fixture output in the same
// discipline (every quote is literal fixture text).
const FIXTURES: Record<string, FixtureEntry> = {
  // hash of scene-arrival
  '0530edf03a8c564bb8fc8908504b7a41435eeb880c4d855b71ee001b661e1419': {
    summary: 'Elias sees his reflection and leaves a letter from his brother Tomas unopened.',
    summary_evidence: [
      { block_id: 'scene-arrival-p1', exact_quote: 'Elias studied his reflection in the dark window. His grey eyes looked almost silver in the rain.', prefix: '', suffix: '' },
      { block_id: 'scene-arrival-p2', exact_quote: 'He folded the letter from Tomas without opening it. He had not spoken to his brother since the trial.', prefix: '', suffix: '' },
    ],
    entities: [
      { key: 'e-elias', known_entity_id: null, name: 'Elias', kind: 'character' },
      { key: 'e-tomas', known_entity_id: null, name: 'Tomas', kind: 'character' },
    ],
    facts: [
      {
        key: 'f-eyes', subject_key: 'e-elias', predicate: 'eye_color', value: 'grey',
        epistemic_scope: 'explicit_narration', holder_key: null, time_label: 'arrival scene',
        evidence: [{ block_id: 'scene-arrival-p1', exact_quote: 'His grey eyes looked almost silver in the rain.', prefix: 'Elias studied his reflection in the dark window. ', suffix: '' }],
      },
      {
        key: 'f-brother', subject_key: 'e-elias', predicate: 'brother', value: 'Tomas',
        epistemic_scope: 'explicit_narration', holder_key: null, time_label: null,
        evidence: [{ block_id: 'scene-arrival-p2', exact_quote: 'He folded the letter from Tomas without opening it. He had not spoken to his brother since the trial.', prefix: '', suffix: '' }],
      },
    ],
    beats: [
      {
        key: 'b-estrangement', description: 'The unopened letter and silence since the trial establish estrangement.',
        functions: ['setup'],
        evidence: [{ block_id: 'scene-arrival-p2', exact_quote: 'He folded the letter from Tomas without opening it. He had not spoken to his brother since the trial.', prefix: '', suffix: '' }],
      },
    ],
  },
  // hash of scene-chapel
  '9dba4ac9ea377c46824e3db5278bf5f5cf1edd9c26baa5cf52fe6aa40d8458d3': {
    summary: 'The chapel ledger reveals that Tomas secretly paid for Elias\'s escape before the trial; Elias rejects the idea that this settles anything.',
    summary_evidence: [
      { block_id: 'scene-chapel-p1', exact_quote: 'The chapel ledger lay open beneath Elias\'s hand. Beside the payment for his escape was a name: Tomas.', prefix: '', suffix: '' },
      { block_id: 'scene-chapel-p2', exact_quote: 'His brother had paid the ferryman three nights before the trial. The receipt bore the ferryman\'s seal.', prefix: '', suffix: '' },
    ],
    entities: [
      { key: 'e-elias', known_entity_id: null, name: 'Elias', kind: 'character' },
      { key: 'e-tomas', known_entity_id: null, name: 'Tomas', kind: 'character' },
      { key: 'e-mara', known_entity_id: null, name: 'Mara', kind: 'character' },
      { key: 'e-chapel', known_entity_id: null, name: 'the old chapel', kind: 'place' },
    ],
    facts: [
      {
        key: 'f-payer', subject_key: 'e-tomas', predicate: 'paid_escape_for', value: 'Elias',
        epistemic_scope: 'explicit_narration', holder_key: null, time_label: 'three nights before the trial',
        evidence: [{ block_id: 'scene-chapel-p2', exact_quote: 'His brother had paid the ferryman three nights before the trial.', prefix: '', suffix: " The receipt bore the ferryman's seal." }],
      },
      {
        key: 'f-ledger-name', subject_key: 'e-elias', predicate: 'ledger_shows_payer', value: 'Tomas',
        epistemic_scope: 'explicit_narration', holder_key: null, time_label: null,
        evidence: [{ block_id: 'scene-chapel-p1', exact_quote: 'Beside the payment for his escape was a name: Tomas.', prefix: 'The chapel ledger lay open beneath Elias\'s hand. ', suffix: '' }],
      },
      {
        key: 'f-not-even', subject_key: 'e-elias', predicate: 'stance_on_debt', value: 'not settled',
        epistemic_scope: 'character_belief', holder_key: 'e-elias', time_label: null,
        evidence: [{ block_id: 'scene-chapel-p3', exact_quote: '"That does not make us even," Elias said.', prefix: '', suffix: ' He shut the ledger before Mara could answer.' }],
      },
    ],
    beats: [
      {
        key: 'b-ledger-reversal', description: 'The ledger reframes the escape: the brother Elias resents is the one who bought his freedom.',
        functions: ['reversal', 'recontextualization'],
        evidence: [{ block_id: 'scene-chapel-p2', exact_quote: 'His brother had paid the ferryman three nights before the trial. The receipt bore the ferryman\'s seal.', prefix: '', suffix: '' }],
      },
    ],
  },
  // hash of scene-crossing
  '3863656129fbc2a197c1e19048bf2796977c017f18d6c37860670bab934a5f52': {
    summary: 'Under attack at the river crossing the brothers act as one without speaking; afterward Elias walks ahead without a word.',
    summary_evidence: [
      { block_id: 'scene-crossing-p1', exact_quote: 'When the first arrow struck, Tomas lifted the broken gate and Elias ducked beneath it. Neither had needed to ask.', prefix: '', suffix: '' },
      { block_id: 'scene-crossing-p2', exact_quote: 'Across the river, Elias took his pack from his brother and walked ahead without a word.', prefix: '', suffix: '' },
    ],
    entities: [
      { key: 'e-elias', known_entity_id: null, name: 'Elias', kind: 'character' },
      { key: 'e-tomas', known_entity_id: null, name: 'Tomas', kind: 'character' },
    ],
    facts: [
      {
        key: 'f-shield', subject_key: 'e-tomas', predicate: 'shielded_elias_with', value: 'the broken gate',
        epistemic_scope: 'explicit_narration', holder_key: null, time_label: 'the crossing',
        evidence: [{ block_id: 'scene-crossing-p1', exact_quote: 'Tomas lifted the broken gate and Elias ducked beneath it.', prefix: 'When the first arrow struck, ', suffix: ' Neither had needed to ask.' }],
      },
      {
        key: 'f-unspoken', subject_key: 'e-elias', predicate: 'coordination_with', value: 'Tomas',
        epistemic_scope: 'inference', holder_key: null, time_label: 'the crossing',
        evidence: [{ block_id: 'scene-crossing-p1', exact_quote: 'Neither had needed to ask.', prefix: 'When the first arrow struck, Tomas lifted the broken gate and Elias ducked beneath it. ', suffix: '' }],
      },
    ],
    beats: [
      {
        key: 'b-wordless-trust', description: 'The brothers coordinate instantly under fire — the estrangement does not erase their old trust.',
        functions: ['payoff'],
        evidence: [{ block_id: 'scene-crossing-p1', exact_quote: 'When the first arrow struck, Tomas lifted the broken gate and Elias ducked beneath it. Neither had needed to ask.', prefix: '', suffix: '' }],
      },
      {
        key: 'b-aftermath', description: 'Elias walking ahead wordlessly keeps the reconciliation unfinished.',
        functions: ['aftermath'],
        evidence: [{ block_id: 'scene-crossing-p2', exact_quote: 'Across the river, Elias took his pack from his brother and walked ahead without a word.', prefix: '', suffix: '' }],
      },
    ],
  },
  // hash of scene-reunion
  '8f140dee657f697296448b8c2ffbd5c4c85b3d13ce0365a16159e64d72a254d3': {
    summary: 'Tomas asks forgiveness beside the cold hearth; Elias embraces him and names the estrangement finished.',
    summary_evidence: [
      { block_id: 'scene-reunion-p1', exact_quote: 'Tomas waited beside the cold hearth. "Can you forgive me?"', prefix: '', suffix: '' },
      { block_id: 'scene-reunion-p2', exact_quote: 'Elias crossed the room and embraced him. "All of it," he said. "It is over."', prefix: '', suffix: '' },
    ],
    entities: [
      { key: 'e-elias', known_entity_id: null, name: 'Elias', kind: 'character' },
      { key: 'e-tomas', known_entity_id: null, name: 'Tomas', kind: 'character' },
    ],
    facts: [
      {
        key: 'f-forgiveness-asked', subject_key: 'e-tomas', predicate: 'asks_for', value: 'forgiveness',
        epistemic_scope: 'character_belief', holder_key: 'e-tomas', time_label: null,
        evidence: [{ block_id: 'scene-reunion-p1', exact_quote: '"Can you forgive me?"', prefix: 'Tomas waited beside the cold hearth. ', suffix: '' }],
      },
      {
        key: 'f-forgiveness-granted', subject_key: 'e-elias', predicate: 'forgives', value: 'Tomas',
        epistemic_scope: 'character_belief', holder_key: 'e-elias', time_label: null,
        evidence: [{ block_id: 'scene-reunion-p2', exact_quote: 'Elias crossed the room and embraced him. "All of it," he said. "It is over."', prefix: '', suffix: '' }],
      },
    ],
    beats: [
      {
        key: 'b-reconciliation', description: 'The embrace and "It is over" pay off the estrangement set up in the arrival scene.',
        functions: ['payoff', 'decision'],
        evidence: [{ block_id: 'scene-reunion-p2', exact_quote: 'Elias crossed the room and embraced him. "All of it," he said. "It is over."', prefix: '', suffix: '' }],
      },
    ],
  },
};

/** Demo manuscript for seeding a project with the fixture scenes. */
export const DEMO_MANUSCRIPT = manuscript as {
  project_id: string;
  chapters: Array<{ id: string; title: string; order_key: number }>;
  scenes: Array<{ id: string; chapter_id: string; title: string; order_key: number; content: unknown; plain_text: string; content_hash: string }>;
};

/**
 * MP00/MP04: synthetic fixture VARIANTS for edited passages. The mock provider
 * stays honestly bounded (it declines unknown text instead of inventing
 * analysis); tests register a variant for a REVISED passage's content hash so
 * successful re-analysis of edited text can be exercised end to end.
 */
const variants = new Map<string, (typeof FIXTURES)[string]>();

export function registerFixtureVariant(
  contentHash: string,
  variant: (typeof FIXTURES)[string],
): void {
  variants.set(contentHash, variant);
}

export function clearFixtureVariants(): void {
  variants.clear();
}

export function createMockProvider(): AnalysisProvider {
  return {
    id: 'mock-fixture',
    label: 'Mock fixture provider (deterministic demo data — not a general AI analysis)',
    isMock: true,
    async extractScene({ scene_id, content_hash }): Promise<ProviderReply> {
      const entry = variants.get(content_hash) ?? FIXTURES[content_hash];
      if (!entry) {
        return {
          kind: 'declined',
          reason: `declined: the mock provider has fixture output only for the handoff demo scenes; it will not invent analysis for scene "${scene_id}"`,
        };
      }
      return {
        kind: 'result',
        result: {
          schema_version: '1.0',
          // All snapshot/run authority is attached by the application queue.
          ...entry,
        },
      };
    },
  };
}
