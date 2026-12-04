/** Proofreading marks. Offsets are UTF-16 positions within one block's text. */
export type ProofKind = 'spelling' | 'grammar' | 'unusual' | 'ai' | 'editorial';
export interface ProofIssue {
  /** Stable engine/rule identity; wording is not an exception key. */
  producer?: string;
  /** Exact engine version; preference identities remain producer + rule. */
  producerVersion?: string;
  rule?: string;
  advisory?: 'watch-word' | 'watch-phrase' | 'uncommon' | 'custom';
  /** Exact literal used by a book-scoped advisory exception. */
  term?: string;
  occurrence?: string;
  from: number;
  to: number;
  kind: ProofKind;
  message: string;
  /** Replacements offered in the card (spelling suggestions are computed on open). */
  fixes?: string[];
  /** For spelling: the word as written, for suggestions and "Add to dictionary". */
  word?: string;
  /** Stable identity for "Ignore" within this session. */
  key: string;
  /** For AI findings: which saved proofreading run and issue this came from. */
  ai?: { run: string; issue: string };
  editorial?: { finding: string };
}
/** An AI proofreading finding, anchored by exact quote in a block. */
export interface AiFinding {
  run: string; issue: string; block: string; start?: number;
  quote: string; prefix: string; suffix: string;
  replacement: string; explanation: string; category: string;
}

export interface EditorialAnnotation {finding:string;block:string;quote:string;prefix:string;suffix:string;start:number;message:string}

export interface Speller {
  correct(word:string):boolean; suggest(word:string):string[];
  /** Dictionaries checked off the main thread answer a little later; this is told when new answers arrive. */
  subscribe?(listener:()=>void):()=>void;
}
