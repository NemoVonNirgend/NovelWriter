/// <reference lib="webworker" />
/** Spelling for the larger dictionaries (Spanish, French, Russian), kept off
 *  the main thread so loading one never freezes the page. Entirely offline:
 *  the dictionary files are bundled with the app. */
import nspell from 'nspell';

type Request = { kind: 'load'; language: 'es' | 'fr' | 'ru' } | { kind: 'check'; words: string[] };
export type SpellAnswer = { kind: 'ready' } | { kind: 'failed'; message: string } | { kind: 'checked'; results: Array<[string, boolean, string[]]> };

async function files(language: string): Promise<[string, string]> {
  const pick = (mods: [{ default: string }, { default: string }]): [string, string] => [mods[0].default, mods[1].default];
  switch (language) {
    case 'fr': return pick(await Promise.all([import('hunspell-fr/index.aff?raw'), import('hunspell-fr/index.dic?raw')]));
    case 'ru': return pick(await Promise.all([import('hunspell-ru/index.aff?raw'), import('hunspell-ru/index.dic?raw')]));
    default: return pick(await Promise.all([import('hunspell-es/index.aff?raw'), import('hunspell-es/index.dic?raw')]));
  }
}
let engine: ReturnType<typeof nspell> | null = null;
const post = (answer: SpellAnswer) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(answer);
/** "l'homme", "qu'il": correct when each side of the apostrophe is. */
const correct = (word: string): boolean => {
  if (!engine) return true;
  if (engine.correct(word) || engine.correct(word.toLowerCase())) return true;
  const parts = word.split("'");
  return parts.length > 1 && parts.every(p => !p || engine!.correct(p) || engine!.correct(`${p}'`));
};
self.onmessage = async (event: MessageEvent<Request>) => {
  const message = event.data;
  if (message.kind === 'load') {
    try { const [aff, dic] = await files(message.language); engine = nspell(aff, dic); post({ kind: 'ready' }); }
    catch (e) { post({ kind: 'failed', message: e instanceof Error ? e.message : 'The dictionary could not be loaded.' }); }
    return;
  }
  post({ kind: 'checked', results: message.words.map(w => { const ok = correct(w); return [w, ok, ok || !engine ? [] : engine.suggest(w).slice(0, 5)] as [string, boolean, string[]]; }) });
};
