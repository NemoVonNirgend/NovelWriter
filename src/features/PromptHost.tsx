// The native window's in-app text prompt (see services/uiDialogs.ts). One host
// is mounted by App; at most one prompt is pending at a time, and Escape or
// the Cancel button resolves it as a cancellation without touching any state.

import { useEffect, useRef, useState } from 'react';
import { answerPrompt, currentPrompt, subscribePrompts } from '../services/uiDialogs';

export function PromptHost() {
  const [, force] = useState(0);
  useEffect(() => subscribePrompts(() => force((n) => n + 1)), []);
  const pending = currentPrompt();
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (pending) {
      setValue(pending.defaultValue);
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [pending]);
  if (!pending) return null;
  const submit = () => answerPrompt(value);
  return (
    <div className="prompt-host" role="dialog" aria-modal="true" aria-label={pending.message}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.stopPropagation(); answerPrompt(null); }
        if (e.key === 'Enter') { e.stopPropagation(); submit(); }
      }}>
      <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <label htmlFor="prompt-host-input">{pending.message}</label>
        <input id="prompt-host-input" ref={inputRef} value={value} maxLength={400}
          onChange={(e) => setValue(e.target.value)} />
        <div className="button-row">
          <button type="submit" className="primary">OK</button>
          <button type="button" onClick={() => answerPrompt(null)}>Cancel</button>
        </div>
      </form>
    </div>
  );
}
