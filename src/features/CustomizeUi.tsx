import { useEffect, useRef } from 'react';
import { DISPLAY_DEFAULTS, PAGE_WIDTHS, PARAGRAPH_STYLES, PROSE_FONTS, PROSE_SIZES, THEMES, setAppPrefs, useAppPrefs } from '../services/appPrefs';

/** The three theme cards. Shared by Settings → Appearance and Customize UI. */
export function ThemePicker() {
  const app = useAppPrefs();
  return <div className="theme-picker" role="radiogroup" aria-label="Theme">
    {THEMES.map(t => <button type="button" role="radio" aria-checked={app.theme === t.id} key={t.id} className={`theme-card theme-${t.id}`} onClick={() => setAppPrefs({ theme: t.id })}>
      <span className="theme-sample" aria-hidden="true"><span className="desk" /><span className="page"><i /><i /><i /></span></span>
      <strong>{t.label}</strong><span className="muted">{t.note}</span>
    </button>)}
  </div>;
}

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: ReadonlyArray<{ id: T; label: string }>; onChange: (next: T) => void }) {
  return <div className="choice-row"><span>{label}</span>
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map(o => <button type="button" role="radio" key={o.id} aria-checked={value === o.id} onClick={() => onChange(o.id)}>{o.label}</button>)}
    </div>
  </div>;
}

type LineSpacing = 'comfortable' | 'spacious';
const LINE_SPACINGS: ReadonlyArray<{ id: LineSpacing; label: string }> = [{ id: 'comfortable', label: 'Comfortable' }, { id: 'spacious', label: 'Spacious' }];

interface Props {
  lineSpacing: LineSpacing;
  onLineSpacing: (next: LineSpacing) => void;
  showChapters: boolean;
  onShowChapters: (on: boolean) => void;
  showSidePanel: boolean;
  onShowSidePanel: (on: boolean) => void;
  focusMode: boolean;
  onFocusMode: (on: boolean) => void;
  onClose: () => void;
}

/** View → Customize UI…: how the screen looks. Every change applies at once,
 *  so the page behind the dialog is the preview. Nothing here touches prose,
 *  notes or exports. */
export function CustomizeUi(p: Props) {
  const app = useAppPrefs();
  const card = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    card.current?.focus();
    return () => previous?.focus?.();
  }, []);
  const reset = () => {
    setAppPrefs({ ...DISPLAY_DEFAULTS });
    p.onLineSpacing('comfortable'); p.onShowChapters(true); p.onShowSidePanel(true); p.onFocusMode(false);
  };
  return <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) p.onClose(); }}>
    <section ref={card} tabIndex={-1} className="overlay-card customize-ui" role="dialog" aria-modal="true" aria-label="Customize UI"
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); p.onClose(); } }}>
      <header className="overlay-header"><h2>Customize UI</h2></header>
      <div className="customize-body">
        <p className="muted">Changes apply straight away and only affect how the app looks on this computer. Your writing and exports are not changed.</p>

        <h3>Theme</h3>
        <ThemePicker />

        <h3>Writing page</h3>
        <Choice label="Text size" value={app.proseSize} options={PROSE_SIZES} onChange={proseSize => setAppPrefs({ proseSize })} />
        <Choice label="Typeface" value={app.proseFont} options={PROSE_FONTS} onChange={proseFont => setAppPrefs({ proseFont })} />
        <Choice label="Page width" value={app.pageWidth} options={PAGE_WIDTHS} onChange={pageWidth => setAppPrefs({ pageWidth })} />
        <Choice label="Paragraphs" value={app.paragraphStyle} options={PARAGRAPH_STYLES} onChange={paragraphStyle => setAppPrefs({ paragraphStyle })} />
        <Choice label="Line spacing (this book)" value={p.lineSpacing} options={LINE_SPACINGS} onChange={p.onLineSpacing} />
        <div className={`customize-preview ${p.lineSpacing === 'spacious' ? 'spacious' : ''}`} aria-label="Sample of the writing page"><p>The ferry bell rang twice across the water, and nobody on the quay looked up.</p><p>“Late again,” said the ferryman.</p></div>

        <h3>Layout</h3>
        <label className="check"><input type="checkbox" checked={p.showChapters} disabled={p.focusMode} onChange={e => p.onShowChapters(e.target.checked)} />Show the chapter list on the left</label>
        <label className="check"><input type="checkbox" checked={p.showSidePanel} disabled={p.focusMode} onChange={e => p.onShowSidePanel(e.target.checked)} />Show the side panel on the right</label>
        <label className="check"><input type="checkbox" checked={p.focusMode} onChange={e => p.onFocusMode(e.target.checked)} />Focus mode: hide everything except the page</label>
      </div>
      <footer className="customize-footer"><button type="button" className="quiet" onClick={reset}>Reset to defaults</button><button type="button" className="primary" onClick={p.onClose}>Done</button></footer>
    </section>
  </div>;
}
