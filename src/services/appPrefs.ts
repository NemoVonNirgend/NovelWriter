import {normalizeProofText,applyProofAction,emptyProofPreferences} from '../domain/proofPreferences';
import { useSyncExternalStore } from 'react';
import { DIALECTS, guessDialect } from '../proofreading/spelling';
import type { Dialect } from '../proofreading/spelling';

/** Per-computer preferences (not per book): look and proofreading.
 *  Kept in webview storage; a failure to read or write just means defaults. */
export type Theme = 'graphite' | 'paper' | 'classic' | 'contrast';
export type ProseSize = 'small' | 'medium' | 'large' | 'xlarge';
export type PageWidth = 'narrow' | 'medium' | 'wide';
export type ProseFont = 'serif' | 'sans' | 'typewriter';
export type ParagraphStyle = 'spaced' | 'indented';
export interface AppPrefs {
  contextWindows:Record<string,number>;
  webResearch:boolean;
  theme: Theme;
  /** Size of the manuscript text on the writing page. */
  proseSize: ProseSize;
  /** How wide the writing page may grow. */
  pageWidth: PageWidth;
  /** Typeface of the manuscript on screen. Never part of the saved prose or exports. */
  proseFont: ProseFont;
  /** A gap between paragraphs, or a first-line indent like a printed novel. Screen only. */
  paragraphStyle: ParagraphStyle;
  /** Curly quotes, em dashes and ellipses as the author types. */
  smartPunctuation: boolean;
  /** Show spaces, line breaks and paragraph ends on the page. */
  showInvisibles: boolean;
  /** Names from the story records are linked in the prose. */
  linkNames: boolean;
  /** The line being typed stays at a steady height. */
  typewriter: boolean;
  /** Dim everything but the current paragraph or sentence. */
  focusText: 'off' | 'paragraph' | 'sentence';
  /** Read-aloud speed, 0.8 to 1.5. */
  readRate: number;
  spelling: boolean;
  grammar: boolean;
  /** Green underline: rare words and phrasing that often reads as AI-written. */
  unusual: boolean;
  /** Small AI pass after each save (needs the assistant on for the book). */
  aiProofread: boolean;
  /** Words the author added to their dictionary. */
  dictionary: string[];
  /** Spelling dictionary. */
  dialect: Dialect;
  /** Side panel width in pixels; the same for every tab. */
  panelWidth: number;
  /** Folder the last book was created in or opened from; '' until then. */
  booksFolder: string;
  /** Books removed from this computer's library; originals stay on disk. */
  hiddenBooks: string[];
  /** Keep timestamped copies of the open book automatically (desktop app). */
  autoBackup: boolean;
  /** How many automatic backups of each book to keep. */
  backupKeep: number;
  /** Where automatic backups go; '' means a Backups folder beside the book. */
  backupFolder: string;
  /** The scene each book was last open on (book id → scene id), to continue from. */
  lastScene: Record<string, string>;
  /** Series name by book file path, for grouping books on the opening page. */
  series: Record<string, string>;
  /** Show the fade-in welcome for every newly created novel on this computer. */
  showNewBookWelcome: boolean;
  /** Prices the author entered, per million tokens, by model name. */
  aiPrices: Record<string, { input: number; output: number }>;
}
export const THEMES: ReadonlyArray<{ id: Theme; label: string; note: string }> = [
  { id: 'graphite', label: 'Graphite', note: 'Neutral charcoal. Easy on the eyes for long sessions.' },
  { id: 'paper', label: 'Paper & ink', note: 'Warm paper page, dark ink, quiet margins.' },
  { id: 'classic', label: 'Classic', note: 'A white page on a grey desk, like a word processor.' },
  { id: 'contrast', label: 'High contrast', note: 'White on black with strong outlines, for low vision or bright rooms.' },
];
export const PROSE_SIZES: ReadonlyArray<{ id: ProseSize; label: string }> = [
  { id: 'small', label: 'Small' }, { id: 'medium', label: 'Medium' }, { id: 'large', label: 'Large' }, { id: 'xlarge', label: 'Extra large' },
];
export const PAGE_WIDTHS: ReadonlyArray<{ id: PageWidth; label: string }> = [
  { id: 'narrow', label: 'Narrow' }, { id: 'medium', label: 'Medium' }, { id: 'wide', label: 'Wide' },
];
export const PROSE_FONTS: ReadonlyArray<{ id: ProseFont; label: string }> = [
  { id: 'serif', label: 'Book serif' }, { id: 'sans', label: 'Clean sans' }, { id: 'typewriter', label: 'Typewriter' },
];
export const PARAGRAPH_STYLES: ReadonlyArray<{ id: ParagraphStyle; label: string }> = [
  { id: 'spaced', label: 'Spaced' }, { id: 'indented', label: 'First-line indent' },
];
/** The screen choices Customize UI can reset; proofreading choices are separate. */
export const DISPLAY_DEFAULTS = { theme: 'graphite', proseSize: 'medium', pageWidth: 'medium', proseFont: 'serif', paragraphStyle: 'spaced' } as const satisfies Partial<AppPrefs>;
const DEFAULTS: AppPrefs = { hiddenBooks:[],contextWindows:{},webResearch:true,...DISPLAY_DEFAULTS, smartPunctuation: true, showInvisibles: false, linkNames: true, typewriter: false, focusText: 'off', readRate: 1, spelling: true, grammar: true, unusual: true, aiProofread: true, dictionary: [], panelWidth: 420, dialect: guessDialect(), booksFolder: '', autoBackup: true, backupKeep: 10, backupFolder: '', lastScene: {}, series: {}, aiPrices: {}, showNewBookWelcome: true };
const KEY = 'novel-editor.app-prefs.v1';
const MAX_WORDS = 5000;

function load(): AppPrefs {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? 'null') as Partial<AppPrefs> | null;
    if (!raw || typeof raw !== 'object') return DEFAULTS;
    return {
      contextWindows:raw.contextWindows&&typeof raw.contextWindows==='object'?Object.fromEntries(Object.entries(raw.contextWindows).filter(([k,v])=>k.length<=200&&Number.isSafeInteger(v)&&v>=4000&&v<=2_000_000)): {},
      webResearch:raw.webResearch!==false,
      theme: THEMES.some(t => t.id === raw.theme) ? raw.theme as Theme : DEFAULTS.theme,
      proseSize: PROSE_SIZES.some(x => x.id === raw.proseSize) ? raw.proseSize as ProseSize : DEFAULTS.proseSize,
      pageWidth: PAGE_WIDTHS.some(x => x.id === raw.pageWidth) ? raw.pageWidth as PageWidth : DEFAULTS.pageWidth,
      proseFont: PROSE_FONTS.some(x => x.id === raw.proseFont) ? raw.proseFont as ProseFont : DEFAULTS.proseFont,
      paragraphStyle: PARAGRAPH_STYLES.some(x => x.id === raw.paragraphStyle) ? raw.paragraphStyle as ParagraphStyle : DEFAULTS.paragraphStyle,
      smartPunctuation: typeof raw.smartPunctuation === 'boolean' ? raw.smartPunctuation : DEFAULTS.smartPunctuation,
      showInvisibles: raw.showInvisibles === true,
      linkNames: raw.linkNames !== false,
      typewriter: raw.typewriter === true,
      focusText: raw.focusText === 'paragraph' || raw.focusText === 'sentence' ? raw.focusText : 'off',
      readRate: typeof raw.readRate === 'number' && [0.8, 1, 1.2, 1.5].includes(raw.readRate) ? raw.readRate : 1,
      spelling: typeof raw.spelling === 'boolean' ? raw.spelling : DEFAULTS.spelling,
      grammar: typeof raw.grammar === 'boolean' ? raw.grammar : DEFAULTS.grammar,
      unusual: typeof raw.unusual === 'boolean' ? raw.unusual : DEFAULTS.unusual,
      aiProofread: typeof raw.aiProofread === 'boolean' ? raw.aiProofread : DEFAULTS.aiProofread,
      dialect: DIALECTS.some(([d]) => d === raw.dialect) ? raw.dialect as Dialect : DEFAULTS.dialect,
      panelWidth: typeof raw.panelWidth === 'number' && raw.panelWidth >= 320 && raw.panelWidth <= 1600 ? Math.round(raw.panelWidth) : DEFAULTS.panelWidth,
      booksFolder: typeof raw.booksFolder === 'string' && raw.booksFolder.length <= 4096 ? raw.booksFolder : '',
      hiddenBooks:Array.isArray(raw.hiddenBooks)?[...new Set(raw.hiddenBooks.filter((path):path is string=>typeof path==='string'&&!!path&&path.length<=4096&&!path.includes('\0')))].slice(-2000):[],
      autoBackup: typeof raw.autoBackup === 'boolean' ? raw.autoBackup : DEFAULTS.autoBackup,
      backupKeep: typeof raw.backupKeep === 'number' && Number.isInteger(raw.backupKeep) && raw.backupKeep >= 1 && raw.backupKeep <= 100 ? raw.backupKeep : DEFAULTS.backupKeep,
      backupFolder: typeof raw.backupFolder === 'string' && raw.backupFolder.length <= 4096 ? raw.backupFolder : '',
      lastScene: raw.lastScene && typeof raw.lastScene === 'object' && !Array.isArray(raw.lastScene) ? Object.fromEntries(Object.entries(raw.lastScene).filter(([k, v]) => typeof v === 'string' && k.length <= 200 && (v as string).length <= 200).slice(-50)) as Record<string, string> : {},
      series: raw.series && typeof raw.series === 'object' && !Array.isArray(raw.series) ? Object.fromEntries(Object.entries(raw.series).filter(([k, v]) => typeof v === 'string' && !!v.trim() && v.length <= 80 && k.length <= 1000).slice(-500)) as Record<string, string> : {},
      // The legacy introDone flag meant "seen once", not an explicit opt-out.
      showNewBookWelcome: raw.showNewBookWelcome !== false,
      aiPrices: raw.aiPrices && typeof raw.aiPrices === 'object' && !Array.isArray(raw.aiPrices) ? Object.fromEntries(Object.entries(raw.aiPrices as Record<string, { input?: unknown; output?: unknown }>).filter(([k, v]) => k.length <= 200 && !!v && typeof v.input === 'number' && typeof v.output === 'number' && v.input >= 0 && v.output >= 0 && v.input < 1e6 && v.output < 1e6).slice(-50)) as Record<string, { input: number; output: number }> : {},
      dictionary: Array.isArray(raw.dictionary) ? raw.dictionary.filter((w): w is string => typeof w === 'string' && w.length <= 80).slice(0, MAX_WORDS) : [],
    };
  } catch { return DEFAULTS; }
}
let current = load();
const listeners = new Set<() => void>();
export function getAppPrefs(): AppPrefs { return current; }
export function setAppPrefs(change: Partial<AppPrefs>) {
  current = { ...current, ...change };
  try { globalThis.localStorage?.setItem(KEY, JSON.stringify(current)); } catch { /* defaults next launch */ }
  for (const l of listeners) l();
}
/** Library removal must be durable or fail visibly; never report a hidden book
 * as removed when the computer could not save that preference. */
export function setBookManaged(path:string,managed:boolean){
  if(!path||path.length>4096||path.includes('\0'))throw new Error('That book path is invalid.');
  const hiddenBooks=current.hiddenBooks.filter(p=>p!==path);if(!managed)hiddenBooks.push(path);
  if(hiddenBooks.length>2000)throw new Error('The removed-book list is full. Restore some books before removing another.');
  const next={...current,hiddenBooks};
  try{if(!globalThis.localStorage)throw new Error('unavailable');globalThis.localStorage.setItem(KEY,JSON.stringify(next));}
  catch{throw new Error('The library change could not be saved on this computer. The previous list is unchanged.');}
  current=next;for(const listener of listeners)listener();
}
/** Existing app-wide dictionary remains personal; never copied into a book.
 * Failed storage is visible and does not mutate a shared Hunspell engine. */
export function addToDictionary(word:string){
  const w=normalizeProofText(word);applyProofAction(emptyProofPreferences(),{kind:'spelling',word:w,enabled:true});
  if(current.dictionary.some(x=>normalizeProofText(x)===w))return;
  if(current.dictionary.length>=MAX_WORDS)throw new Error('Personal dictionary is full. Remove an entry before adding another.');
  savePersonalDictionary([...current.dictionary,w]);
}
export function removeFromDictionary(word:string){savePersonalDictionary(current.dictionary.filter(x=>x!==word));}
function savePersonalDictionary(words:string[]){
  const next={...current,dictionary:words};
  try{if(!globalThis.localStorage)throw new Error('unavailable');globalThis.localStorage.setItem(KEY,JSON.stringify(next));}
  catch{throw new Error('Personal dictionary could not be saved on this computer. The previous choices are unchanged.');}
  current=next;for(const l of listeners)l();
}
/** Apply the look to the document root (also before React renders). */
export function applyDisplay(prefs: AppPrefs = current) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement.dataset;
  root.theme = prefs.theme; root.proseSize = prefs.proseSize; root.pageWidth = prefs.pageWidth; root.proseFont = prefs.proseFont; root.paragraphs = prefs.paragraphStyle;
}
applyDisplay();
listeners.add(() => applyDisplay());
export function useAppPrefs(): AppPrefs {
  return useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l); }; }, getAppPrefs, getAppPrefs);
}
