import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';

export type MenuEntry =
  | { kind: 'item'; label: string; onSelect: () => void; disabled?: boolean; hint?: string }
  | { kind: 'check'; label: string; checked: boolean; onToggle: (next: boolean) => void; disabled?: boolean }
  | { kind: 'separator' }
  | { kind: 'heading'; label: string };

/** A word-processor style dropdown menu: opens over the page, never leaves it.
 *  Keyboard: Enter/Space/↓ opens, ↑/↓/Home/End move, Escape closes. */
/** `entries` may be a function: it is called each time the menu opens, so
 *  checks and disabled states reflect the editor at that moment. */
export function MenuButton({ label, entries: source,icon,className,disabled }: { label: string; entries: MenuEntry[] | (() => MenuEntry[]);icon?:ReactNode;className?:string;disabled?:boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const menuId = useId();
  const entries = open ? (typeof source === 'function' ? source() : source) : [];

  const items = () => [...(root.current?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)') ?? [])];
  const focusAt = (index: number) => { const all = items(); if (all.length) all[(index + all.length) % all.length].focus(); };

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', outside);
    requestAnimationFrame(() => focusAt(0));
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);

  const close = (refocus = true) => { setOpen(false); if (refocus) button.current?.focus(); };
  const choose = (action: () => void) => { close(false); action(); };

  return <div className={`menu${className?' '+className:''}`} ref={root}
    onKeyDown={e => {
      if (!open) return;
      const all = items(); const at = all.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); focusAt(at + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); focusAt(at - 1); }
      else if (e.key === 'Home') { e.preventDefault(); focusAt(0); }
      else if (e.key === 'End') { e.preventDefault(); focusAt(all.length - 1); }
      else if (e.key === 'Tab') close(false);
    }}>
    <button type="button" ref={button} className="menu-button" aria-label={icon?label:undefined} title={icon?label:undefined} disabled={disabled} aria-haspopup="menu" aria-expanded={open} aria-controls={menuId}
      onClick={() => setOpen(v => !v)} onKeyDown={e => { if (e.key === 'ArrowDown' && !open) { e.preventDefault(); setOpen(true); } }}>
      {icon??label}{!icon&&<span aria-hidden="true" className="caret">▾</span>}
    </button>
    {open && <div className="menu-popover" role="menu" id={menuId} aria-label={label}>
      {entries.map((entry, i) => {
        if (entry.kind === 'separator') return <div key={i} role="separator" className="menu-separator" />;
        if (entry.kind === 'heading') return <div key={i} className="menu-heading" role="presentation">{entry.label}</div>;
        if (entry.kind === 'check') return <button key={i} type="button" role="menuitemcheckbox" aria-checked={entry.checked} disabled={entry.disabled}
          onClick={() => choose(() => entry.onToggle(!entry.checked))}><span className="menu-check" aria-hidden="true">{entry.checked ? '✓' : ''}</span>{entry.label}</button>;
        return <button key={i} type="button" role="menuitem" disabled={entry.disabled} onClick={() => choose(entry.onSelect)}>
          <span className="menu-check" aria-hidden="true" />{entry.label}{entry.hint && <span className="menu-hint">{entry.hint}</span>}</button>;
      })}
    </div>}
  </div>;
}
