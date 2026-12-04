import { useEffect, useRef } from 'react';

const GROUPS: ReadonlyArray<[label: string, characters: string]> = [
  ['Punctuation', '— – … ‘ ’ “ ” « » ‹ › ¡ ¿ § ¶ † ‡ • · ′ ″ ° № ※'],
  ['Accented lower case', 'á à â ä ã å æ ç é è ê ë í ì î ï ñ ó ò ô ö õ ø œ ß ú ù û ü ý ÿ ž š č ł ő ű'],
  ['Accented capitals', 'Á À Â Ä Ã Å Æ Ç É È Ê Ë Í Ì Î Ï Ñ Ó Ò Ô Ö Õ Ø Œ Ú Ù Û Ü Ý Ž Š Č Ł'],
  ['Symbols', '© ® ™ × ÷ ± ½ ¼ ¾ € £ ¥ ¢ $ → ← ↑ ↓ ♠ ♥ ♦ ♣ ★ ☆ ♪'],
];
const NAMES: Record<string, string> = { '—': 'em dash', '–': 'en dash', '…': 'ellipsis', '§': 'section sign', '¶': 'pilcrow', '†': 'dagger', '‡': 'double dagger', '•': 'bullet', '·': 'middle dot', '′': 'prime', '″': 'double prime', '°': 'degree', '№': 'numero', '※': 'reference mark', '«': 'left guillemet', '»': 'right guillemet', '¡': 'inverted exclamation mark', '¿': 'inverted question mark' };

/** Insert → Special character…: click a character to put it at the cursor.
 *  The dialog stays open so several can be inserted in a row. */
export function SpecialCharacters({ onInsert, onClose }: { onInsert: (character: string) => void; onClose: () => void }) {
  const card = useRef<HTMLElement | null>(null);
  useEffect(() => { card.current?.focus(); }, []);
  return <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <section ref={card} tabIndex={-1} className="overlay-card customize-ui" role="dialog" aria-modal="true" aria-label="Special characters"
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
      <header className="overlay-header"><h2>Special characters</h2></header>
      <div className="customize-body">
        <p className="muted">Click a character to insert it where your cursor is.</p>
        {GROUPS.map(([label, characters]) => <div key={label} role="group" aria-label={label}>
          <h3>{label}</h3>
          <div className="character-grid">{characters.split(' ').map(ch => <button key={ch} type="button" title={NAMES[ch] ?? ch} aria-label={NAMES[ch] ? `${ch} ${NAMES[ch]}` : ch} onMouseDown={e => e.preventDefault()} onClick={() => onInsert(ch)}>{ch}</button>)}</div>
        </div>)}
      </div>
      <footer className="customize-footer"><span /><button type="button" className="primary" onClick={onClose}>Done</button></footer>
    </section>
  </div>;
}
