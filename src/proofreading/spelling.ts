/** Red marks: Hunspell spelling, entirely offline. Dictionaries are bundled
 *  with the app (SCOWL-based en_US/en_GB/en_CA/en_AU; Spanish, French and Russian run in a worker) and loaded on first use. */
import nspell from 'nspell';

export type Dialect = 'en-US' | 'en-GB' | 'en-CA' | 'en-AU' | 'es' | 'fr' | 'ru' | 'off';
export const DIALECTS: ReadonlyArray<[Dialect, string]> = [['en-US', 'English (US)'], ['en-GB', 'English (UK)'], ['en-CA', 'English (Canada)'], ['en-AU', 'English (Australia)'],
  ['es', 'Español (Spanish)'], ['fr', 'Français (French)'], ['ru', 'Русский (Russian)'], ['off', 'Another language (no spelling check)']];
export const isEnglish = (d: Dialect): d is 'en-US' | 'en-GB' | 'en-CA' | 'en-AU' => d.startsWith('en-');
/** Words in any script, for dictionaries other than English. */
export const UNICODE_WORD = /\p{L}[\p{L}\p{M}'’-]*[\p{L}\p{M}]|\p{L}/gu;

import type { Speller } from './types';
export type { Speller } from './types';

async function files(d: Dialect): Promise<[string, string]> {
  switch (d) {
    case 'en-GB': return Promise.all([import('hunspell-en-gb/index.aff?raw'), import('hunspell-en-gb/index.dic?raw')]).then(([a, b]) => [a.default, b.default]);
    case 'en-CA': return Promise.all([import('hunspell-en-ca/index.aff?raw'), import('hunspell-en-ca/index.dic?raw')]).then(([a, b]) => [a.default, b.default]);
    case 'en-AU': return Promise.all([import('hunspell-en-au/index.aff?raw'), import('hunspell-en-au/index.dic?raw')]).then(([a, b]) => [a.default, b.default]);
    default: return Promise.all([import('hunspell-en/index.aff?raw'), import('hunspell-en/index.dic?raw')]).then(([a, b]) => [a.default, b.default]);
  }
}

/** A speller whose dictionary lives in a worker. `correct` answers from what
 *  is already known and assumes a new word is fine until the worker says
 *  otherwise, then tells its listeners so the page can be marked again. */
function workerSpeller(language: 'es' | 'fr' | 'ru'): Speller {
  const known = new Map<string, { ok: boolean; suggestions: string[] }>(), asked = new Set<string>(), listeners = new Set<() => void>();
  let queue: string[] = [], ready = false, timer: ReturnType<typeof setTimeout> | null = null;
  const worker = new Worker(new URL('./spellWorker.ts', import.meta.url), { type: 'module', name: 'novel-editor-spelling' });
  const flush = () => { timer = null; if (!ready || !queue.length) return; worker.postMessage({ kind: 'check', words: queue }); queue = []; };
  worker.onmessage = (event: MessageEvent<import('./spellWorker').SpellAnswer>) => {
    const m = event.data;
    if (m.kind === 'ready') { ready = true; flush(); return; }
    if (m.kind === 'failed') { queue = []; return; }
    let wrong = false;
    for (const [word, ok, suggestions] of m.results) { known.set(word, { ok, suggestions }); if (!ok) wrong = true; }
    if (known.size > 60000) { known.clear(); asked.clear(); }
    if (wrong) for (const l of listeners) l();
  };
  worker.postMessage({ kind: 'load', language });
  return {
    correct: (w: string) => {
      const hit = known.get(w); if (hit) return hit.ok;
      if (!asked.has(w)) { asked.add(w); queue.push(w); if (!timer) timer = setTimeout(flush, 30); }
      return true;
    },
    suggest: (w: string) => known.get(w)?.suggestions ?? [],
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
const NO_SPELLING: Speller = { correct: () => true, suggest: () => [] };

const loaded = new Map<Dialect, Promise<Speller>>();
/** One speller per dialect for the life of the app; results are cached. */
export function loadSpeller(d: Dialect): Promise<Speller> {
  let p = loaded.get(d);
  if (!p && !isEnglish(d)) { p = Promise.resolve(d === 'off' ? NO_SPELLING : workerSpeller(d)); loaded.set(d, p); }
  if (!p) {
    p = files(d).then(([aff, dic]) => {
      const engine = nspell(aff, dic);
      const cache = new Map<string, boolean>();
      return {
        correct: (w: string) => { let v = cache.get(w); if (v === undefined) { v = engine.correct(w); if (cache.size > 50000) cache.clear(); cache.set(w, v); } return v; },
        suggest: (w: string) => engine.suggest(w).slice(0, 5),
      };
    });
    loaded.set(d, p);
  }
  return p;
}

let common: Promise<Set<string>> | null = null;
/** ~45k common English words, for the "rare word" check. */
export function loadCommonWords(): Promise<Set<string>> {
  common ??= import('./common-words.txt?raw').then(m => new Set(m.default.split('\n').filter(Boolean)));
  return common;
}

export function guessDialect(language = globalThis.navigator?.language ?? 'en-US'): Dialect {
  const l = language.toLowerCase();
  return l.startsWith('en-gb') || l.startsWith('en-ie') || l.startsWith('en-nz') ? 'en-GB' : l.startsWith('en-ca') ? 'en-CA' : l.startsWith('en-au') ? 'en-AU' : 'en-US';
}
