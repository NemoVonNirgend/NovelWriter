/** Typographer's punctuation while typing: curly quotes, an em dash for two
 *  hyphens and a real ellipsis for three full stops. Only what the author
 *  types is converted, never pasted or existing text, and Backspace right
 *  after a conversion puts back exactly what was typed. */
import { Extension, InputRule } from '@tiptap/react';

/** Text that may come right before an OPENING quotation mark. */
const OPENS_AFTER = String.raw`(?:^|[\s{\[(<'"‘“—–])`;

export const SMART_RULES: ReadonlyArray<{ find: RegExp; typed: string; replacement: string }> = [
  { find: /--$/, typed: '--', replacement: '—' },
  { find: /\.\.\.$/, typed: '...', replacement: '…' },
  { find: new RegExp(`${OPENS_AFTER}(")$`), typed: '"', replacement: '“' },
  { find: /"$/, typed: '"', replacement: '”' },
  { find: new RegExp(`${OPENS_AFTER}(')$`), typed: "'", replacement: '‘' },
  { find: /'$/, typed: "'", replacement: '’' },
];

/** What a run of typed text becomes; used by tests and mirrors the rules above. */
export function smarten(typed: string): string {
  let out = '';
  for (const ch of typed) {
    const text = out + ch;
    const rule = SMART_RULES.find(r => r.find.test(text));
    out = rule ? text.slice(0, text.length - rule.typed.length) + rule.replacement : text;
  }
  return out;
}

export const SmartPunctuation = Extension.create<{ enabled: () => boolean }>({
  name: 'smartPunctuation',
  addOptions() { return { enabled: () => true }; },
  addInputRules() {
    const enabled = this.options.enabled;
    return SMART_RULES.map(rule => new InputRule({
      find: rule.find,
      handler: ({ state, range, match }) => {
        if (!enabled()) return null;
        // Same range arithmetic as the editor library's own text rules: when
        // the pattern has a capture group (an opening quote after a space),
        // only the captured punctuation is replaced, not what precedes it.
        let insert = rule.replacement, start = range.from;
        const end = range.to;
        if (match[1]) {
          const offset = match[0].lastIndexOf(match[1]);
          insert += match[0].slice(offset + match[1].length);
          start += offset;
          const cutOff = start - end;
          if (cutOff > 0) { insert = match[0].slice(offset - cutOff, offset) + insert; start = end; }
        }
        state.tr.insertText(insert, start, end);
      },
    }));
  },
});
