// Strict runtime validation of extraction results (contracts/extraction.schema
// .json "1.0"). Model output is UNTRUSTED DATA: unknown fields are rejected,
// every quote must be literally present in the committed snapshot with its
// claimed context, and IDs/keys are cross-checked. Validation failure is a
// terminal job error — it must not trigger repair loops (docs/02).

import { buildAnchor, locateQuoteInBlocks } from './anchors';
import type { Block } from './editorProjection';
import type { EnrichedExtraction, EntityKind, EpistemicScope, ExtractionResult, Quote } from './types';

const ENTITY_KINDS: EntityKind[] = ['character', 'place', 'item', 'organization', 'other'];
const EPISTEMIC: EpistemicScope[] = ['explicit_narration', 'character_belief', 'reported_claim', 'inference'];
const BEAT_FUNCTIONS = [
  'setup', 'reinforcement', 'partial_answer', 'payoff', 'reversal', 'recontextualization',
  'new_question', 'escalation', 'decision', 'consequence', 'aftermath',
];
const HASH_RE = /^[a-f0-9]{64}$/;

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

function fail(path: string, why: string): never {
  throw new ValidationError(`${path}: ${why}`);
}

function checkString(path: string, value: unknown, min: number, max: number): string {
  if (typeof value !== 'string') fail(path, 'expected string');
  if (value.length < min || value.length > max) fail(path, `length ${value.length} outside [${min}, ${max}]`);
  return value;
}

function checkKeys(path: string, value: Record<string, unknown>, allowed: string[]): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(path, `unknown field "${key}"`);
  }
}

function parseQuote(path: string, raw: unknown): Quote {
  if (!raw || typeof raw !== 'object') fail(path, 'expected object');
  checkKeys(path, raw as Record<string, unknown>, ['block_id', 'exact_quote', 'prefix', 'suffix']);
  const q = raw as Record<string, unknown>;
  return {
    block_id: checkString(`${path}.block_id`, q.block_id, 1, 160),
    exact_quote: checkString(`${path}.exact_quote`, q.exact_quote, 1, 2000),
    prefix: checkString(`${path}.prefix`, q.prefix, 0, 200),
    suffix: checkString(`${path}.suffix`, q.suffix, 0, 200),
  };
}

function parseQuoteArray(path: string, raw: unknown, min: number, max: number): Quote[] {
  if (!Array.isArray(raw)) fail(path, 'expected array');
  if (raw.length < min || raw.length > max) fail(path, `items ${raw.length} outside [${min}, ${max}]`);
  return raw.map((item, i) => parseQuote(`${path}[${i}]`, item));
}

/** Structural validation per the JSON Schema semantics (additionalProperties
 *  false, required fields, enums, limits). */
export function validateExtractionShape(raw: unknown): ExtractionResult {
  if (!raw || typeof raw !== 'object') fail('$', 'expected object');
  checkKeys('$', raw as Record<string, unknown>, [
    'schema_version', 'project_id', 'scene_id', 'scene_revision', 'source_content_hash',
    'summary', 'summary_evidence', 'entities', 'facts', 'beats',
  ]);
  const r = raw as Record<string, unknown>;
  if (r.schema_version !== '1.0') fail('$.schema_version', 'must be "1.0"');
  const entitiesRaw = Array.isArray(r.entities) ? r.entities : fail('$.entities', 'expected array');
  if (entitiesRaw.length > 50) fail('$.entities', 'more than 50 items');
  const entities = entitiesRaw.map((e, i) => {
    const path = `$.entities[${i}]`;
    if (!e || typeof e !== 'object') fail(path, 'expected object');
    checkKeys(path, e as Record<string, unknown>, ['key', 'known_entity_id', 'name', 'kind']);
    const ent = e as Record<string, unknown>;
    return {
      key: checkString(`${path}.key`, ent.key, 1, 160),
      known_entity_id: ent.known_entity_id === null ? null : checkString(`${path}.known_entity_id`, ent.known_entity_id, 1, 160),
      name: checkString(`${path}.name`, ent.name, 1, 200),
      kind: ENTITY_KINDS.includes(ent.kind as EntityKind) ? (ent.kind as EntityKind) : fail(`${path}.kind`, `unknown kind "${ent.kind}"`),
    };
  });
  const factsRaw = Array.isArray(r.facts) ? r.facts : fail('$.facts', 'expected array');
  if (factsRaw.length > 100) fail('$.facts', 'more than 100 items');
  const facts = factsRaw.map((f, i) => {
    const path = `$.facts[${i}]`;
    if (!f || typeof f !== 'object') fail(path, 'expected object');
    checkKeys(path, f as Record<string, unknown>, [
      'key', 'subject_key', 'predicate', 'value', 'epistemic_scope', 'holder_key', 'time_label', 'evidence',
    ]);
    const fact = f as Record<string, unknown>;
    return {
      key: checkString(`${path}.key`, fact.key, 1, 160),
      subject_key: checkString(`${path}.subject_key`, fact.subject_key, 1, 160),
      predicate: checkString(`${path}.predicate`, fact.predicate, 1, 200),
      value: checkString(`${path}.value`, fact.value, 1, 1000),
      epistemic_scope: EPISTEMIC.includes(fact.epistemic_scope as EpistemicScope)
        ? (fact.epistemic_scope as EpistemicScope)
        : fail(`${path}.epistemic_scope`, `unknown scope "${fact.epistemic_scope}"`),
      holder_key: fact.holder_key === null ? null : checkString(`${path}.holder_key`, fact.holder_key, 1, 160),
      time_label: fact.time_label === null ? null : checkString(`${path}.time_label`, fact.time_label, 1, 200),
      evidence: parseQuoteArray(`${path}.evidence`, fact.evidence, 1, 12),
    };
  });
  const beatsRaw = Array.isArray(r.beats) ? r.beats : fail('$.beats', 'expected array');
  if (beatsRaw.length > 50) fail('$.beats', 'more than 50 items');
  const beats = beatsRaw.map((b, i) => {
    const path = `$.beats[${i}]`;
    if (!b || typeof b !== 'object') fail(path, 'expected object');
    checkKeys(path, b as Record<string, unknown>, ['key', 'description', 'functions', 'evidence']);
    const beat = b as Record<string, unknown>;
    const fns = Array.isArray(beat.functions) ? beat.functions : fail(`${path}.functions`, 'expected array');
    if (fns.length < 1 || fns.length > 10) fail(`${path}.functions`, 'must have 1..10 functions');
    for (const fn of fns) {
      if (!BEAT_FUNCTIONS.includes(fn as string)) fail(`${path}.functions`, `unknown function "${fn}"`);
    }
    return {
      key: checkString(`${path}.key`, beat.key, 1, 160),
      description: checkString(`${path}.description`, beat.description, 1, 1500),
      functions: fns as string[],
      evidence: parseQuoteArray(`${path}.evidence`, beat.evidence, 1, 12),
    };
  });
  return {
    schema_version: '1.0',
    project_id: checkString('$.project_id', r.project_id, 1, 160),
    scene_id: checkString('$.scene_id', r.scene_id, 1, 160),
    scene_revision: typeof r.scene_revision === 'number' && Number.isInteger(r.scene_revision) && r.scene_revision >= 1
      ? r.scene_revision
      : fail('$.scene_revision', 'expected integer >= 1'),
    source_content_hash: HASH_RE.test(String(r.source_content_hash)) ? String(r.source_content_hash) : fail('$.source_content_hash', 'expected sha256 hex'),
    summary: checkString('$.summary', r.summary, 1, 3000),
    summary_evidence: parseQuoteArray('$.summary_evidence', r.summary_evidence, 1, 20),
    entities,
    facts,
    beats,
  };
}

export interface ValidateContext {
  project_id: string;
  scene_id: string;
  scene_revision: number;
  source_content_hash: string;
  /** Block projection of the committed snapshot this job captured. */
  blocks: Block[];
  /** Existing app entity IDs, for known_entity_id checks. */
  knownEntityIds: Set<string>;
}

/** Full pipeline: shape check, input-version check, quote support check, then
 *  enrichment (durable anchors, first-seen provenance). Throws ValidationError
 *  on the first problem. */
export async function validateAndEnrich(raw: unknown, ctx: ValidateContext): Promise<EnrichedExtraction> {
  const result = validateExtractionShape(raw);
  if (result.project_id !== ctx.project_id) fail('$.project_id', 'does not match the job');
  if (result.scene_id !== ctx.scene_id) fail('$.scene_id', 'does not match the job');
  if (result.scene_revision !== ctx.scene_revision) fail('$.scene_revision', 'does not match the job');
  if (result.source_content_hash !== ctx.source_content_hash) fail('$.source_content_hash', 'does not match the committed snapshot');

  const entityKeys = new Set(result.entities.map((e) => e.key));
  for (const quote of [...result.summary_evidence, ...result.facts.flatMap((f) => f.evidence), ...result.beats.flatMap((b) => b.evidence)]) {
    if (!locateQuoteInBlocks(ctx.blocks, quote)) {
      fail('evidence', `quote not found with claimed context in block "${quote.block_id}": "${quote.exact_quote.slice(0, 60)}…"`);
    }
  }
  for (const e of result.entities) {
    if (e.known_entity_id !== null && !ctx.knownEntityIds.has(e.known_entity_id)) {
      fail('$.entities', `known_entity_id "${e.known_entity_id}" does not exist`);
    }
  }
  for (const f of result.facts) {
    if (!entityKeys.has(f.subject_key)) fail('$.facts', `subject_key "${f.subject_key}" not defined in entities`);
    if (f.holder_key !== null && !entityKeys.has(f.holder_key)) fail('$.facts', `holder_key "${f.holder_key}" not defined in entities`);
  }

  // Enrichment: durable anchors for every fact, first-seen provenance per entity.
  const anchorCtx = {
    project_id: ctx.project_id,
    scene_id: ctx.scene_id,
    scene_revision: ctx.scene_revision,
    source_content_hash: ctx.source_content_hash,
    blocks: ctx.blocks,
  };
  const enrichedFacts = [];
  const firstAnchorByEntityKey = new Map<string, Awaited<ReturnType<typeof buildAnchor>>>();
  for (const f of result.facts) {
    const anchor = await buildAnchor({ ...anchorCtx, quote: f.evidence[0] });
    if (!firstAnchorByEntityKey.has(f.subject_key)) firstAnchorByEntityKey.set(f.subject_key, anchor);
    enrichedFacts.push({ ...f, anchor });
  }
  let fallbackAnchor: Awaited<ReturnType<typeof buildAnchor>> | null = null;
  if (result.summary_evidence.length > 0) {
    fallbackAnchor = await buildAnchor({ ...anchorCtx, quote: result.summary_evidence[0] });
  }
  const enrichedEntities = result.entities.map((e) => ({
    ...e,
    first_seen_anchor: firstAnchorByEntityKey.get(e.key) ?? fallbackAnchor,
    first_seen_revision: ctx.scene_revision,
  }));
  return { ...result, entities: enrichedEntities, facts: enrichedFacts };
}
