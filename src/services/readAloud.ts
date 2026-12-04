/** Read aloud with the computer's own voices (the Web Speech API in the app's
 *  web view). Nothing is sent anywhere. One paragraph is spoken at a time so
 *  the page can follow along and stopping is immediate. */
export interface ReadItem { text: string; /** Document position inside the paragraph, for the highlight. */ pos: number }
export interface ReadAloudHandlers { onParagraph: (item: ReadItem | null) => void; onEnd: () => void; onError: (message: string) => void }
export const RATES = [['0.8', 'Slower'], ['1', 'Normal'], ['1.2', 'Faster'], ['1.5', 'Fast']] as const;

export const canReadAloud = (): boolean => typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';

/** Voices for a language tag, best first: an exact match, then the same language. */
export function voicesFor(language: string, voices: readonly SpeechSynthesisVoice[]): SpeechSynthesisVoice[] {
  const want = language.toLowerCase(), base = want.split('-')[0];
  const score = (v: SpeechSynthesisVoice) => { const l = v.lang.toLowerCase().replace('_', '-'); return l === want ? 0 : l.split('-')[0] === base ? 1 : 9; };
  return voices.filter(v => score(v) < 9).sort((a, b) => score(a) - score(b) || Number(b.localService) - Number(a.localService) || a.name.localeCompare(b.name));
}

export class ReadAloud {
  private items: ReadItem[] = []; private at = 0; private stopped = true; private paused = false;
  private readonly handlers: ReadAloudHandlers;
  constructor(handlers: ReadAloudHandlers) { this.handlers = handlers; }
  get active() { return !this.stopped; }
  get isPaused() { return this.paused; }

  start(items: ReadItem[], options: { language: string; rate: number; voice?: string }) {
    this.stop(false);
    this.items = items.filter(i => i.text.trim()); this.at = 0;
    if (!this.items.length) { this.handlers.onError('There is nothing to read from here.'); return; }
    if (!canReadAloud()) { this.handlers.onError('This computer has no voice for reading aloud.'); return; }
    this.stopped = false; this.paused = false;
    this.speak(options);
  }
  private speak(options: { language: string; rate: number; voice?: string }) {
    if (this.stopped) return;
    const item = this.items[this.at];
    if (!item) { this.finish(); return; }
    const u = new SpeechSynthesisUtterance(item.text);
    const voices = window.speechSynthesis.getVoices(), voice = voices.find(v => v.name === options.voice) ?? voicesFor(options.language, voices)[0];
    if (voice) u.voice = voice;
    u.lang = voice?.lang ?? options.language; u.rate = options.rate;
    u.onend = () => { if (this.stopped) return; this.at++; this.speak(options); };
    u.onerror = e => { if (this.stopped || e.error === 'canceled' || e.error === 'interrupted') return; this.stop(false); this.handlers.onError('Reading aloud stopped: the voice is not available.'); };
    this.handlers.onParagraph(item);
    window.speechSynthesis.speak(u);
  }
  pause() { if (!this.stopped && !this.paused) { window.speechSynthesis.pause(); this.paused = true; } }
  resume() { if (!this.stopped && this.paused) { window.speechSynthesis.resume(); this.paused = false; } }
  private finish() { this.stopped = true; this.paused = false; this.handlers.onParagraph(null); this.handlers.onEnd(); }
  stop(notify = true) {
    const was = !this.stopped; this.stopped = true; this.paused = false;
    if (canReadAloud()) window.speechSynthesis.cancel();
    if (was) { this.handlers.onParagraph(null); if (notify) this.handlers.onEnd(); }
  }
}
