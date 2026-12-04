/** Blue marks: local, deterministic grammar and punctuation checks. Each rule
 *  is narrow on purpose; fiction breaks rules deliberately, so a rule only
 *  fires on patterns that are almost always accidents. */
import type { ProofIssue } from './types';

type Rule = { id:string; re: RegExp; message: string | ((m: RegExpExecArray) => string); fix?: (m: RegExpExecArray) => string | null; group?: number };

// Context-sensitive homophones and article pronunciation belong to contextual
// review, not broad regex substitutions that damage valid prose.
const ABBREVIATIONS = /(?:\b(?:Mr|Mrs|Ms|Dr|St|Mt|Jr|Sr|vs|etc|e\.g|i\.e|No|Prof|Capt|Lt|Sgt|Col|Gen)\.)$/;
const caseLike = (sample: string, word: string) => sample[0] === sample[0].toUpperCase() ? word[0].toUpperCase() + word.slice(1) : word;

const RULES: Rule[] = [
  { id:'repeated-word', re: /\b([A-Za-z]+)\s+\1\b/gi, message: m => `“${m[1]}” is repeated.`, fix: m => m[1],
    group: -1 },
  { id:'pronoun-i', re: /(?<![\w.])i(?![\w.'’])/g, message: 'The pronoun “I” is always capitalised.', fix: () => 'I' },
  { id:'modal-have', re: /\b(could|would|should|must|might)\s+of\b/gi, message: m => `“${m[1]} of” should be “${m[1]} have”.`, fix: m => `${m[1]} have` },
  { id:'a-lot', re: /\balot\b/gi, message: '“a lot” is two words.', fix: m => caseLike(m[0], 'a lot') },
  { id:'negative-have', re: /\b(?:should|would|could)n['’]t of\b/gi, message: 'Use “have”, not “of”.', fix: m => m[0].replace(/of$/i, 'have') },
  { id:'space-before-punctuation', re: /[ \t]+([,.;:!?])(?!\.)/g, message: 'No space before punctuation.', fix: m => m[1] },
  { id:'space-after-comma', re: /([a-z])([,;])([A-Za-z])/g, message: 'Add a space after the punctuation.', fix: m => `${m[1]}${m[2]} ${m[3]}` },
  { id:'space-after-stop', re: /([a-z]{2})\.([A-Z][a-z])/g, message: 'Add a space after the full stop.', fix: m => `${m[1]}. ${m[2]}` },
  { id:'extra-space', re: /(\S) {2,}(?=\S)/g, message: 'Extra space.', fix: m => `${m[1]} ` },
  { id:'repeated-punctuation', re: /([!?,;:])\1+/g, message: 'Repeated punctuation.', fix: m => m[1] },
];
// Real doubled words in English; never flag these.
const DOUBLES = new Set(['had', 'that', 'is', 'do', 'bye', 'no', 'yes', 'so', 'very', 'really', 'knock', 'tut', 'ha', 'oh', 'go', 'far', 'never', 'more', 'over', 'round', 'again', 'on', 'out', 'blah', 'yeah', 'please', 'help', 'run', 'come', 'wait', 'stop', 'now', 'down', 'up', 'away', 'faster', 'closer', 'louder']);

export function grammarIssues(text: string): ProofIssue[] {
  const out: ProofIssue[] = [];
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    for (let m = rule.re.exec(text); m; m = rule.re.exec(text)) {
      if (m[0].length === 0) { rule.re.lastIndex++; continue; }
      if (rule.group === -1 && DOUBLES.has(m[1].toLowerCase())) continue;
      const fix = rule.fix ? rule.fix(m) : null;
      if (rule.fix && fix === null) continue; // rule declined (an exception applies)
      const message = typeof rule.message === 'function' ? rule.message(m) : rule.message;
      out.push({ from: m.index, to: m.index + m[0].length, kind: 'grammar', producer:'local-grammar', rule:rule.id, message, fixes: fix !== null ? [fix] : undefined, key: `grammar:${message}:${m[0]}` });
    }
  }
  // A sentence that starts in lowercase, after . ! or ? that is not inside
  // quotation marks and not an abbreviation ("Mr.", "e.g.", "...").
  const start = /([.!?])(\s+)([a-z][a-z']*)/g;
  for (let m = start.exec(text); m; m = start.exec(text)) {
    const before = text.slice(0, m.index + 1);
    if (/\.\.\.$|…$/.test(before) || ABBREVIATIONS.test(before) || /[.!?]["”’)]$/.test(before)) continue;
    const at = m.index + m[1].length + m[2].length;
    if (text[at + m[3].length] === '.' && m[3].length <= 2) continue; // e.g. / i.e.
    out.push({ from: at, to: at + m[3].length, kind: 'grammar', producer:'local-grammar', rule:'sentence-capital', message: 'Start the sentence with a capital letter.', fixes: [m[3][0].toUpperCase() + m[3].slice(1)], key: `grammar:capital:${m[3]}` });
  }
  return out.sort((a,b)=>a.from-b.from||b.to-a.to);
}


export const LOCAL_GRAMMAR_RULES = [...RULES.map(r=>({producer:'local-grammar',rule:r.id})),{producer:'local-grammar',rule:'sentence-capital'}];
