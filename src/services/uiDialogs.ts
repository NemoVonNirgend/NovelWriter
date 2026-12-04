// Author-facing questions must never use window.prompt/confirm/alert directly:
// the macOS WKWebView behind Tauri implements none of the JS panel delegates,
// so prompt() resolves null and confirm() resolves false WITHOUT showing
// anything — every "create chapter / discard draft / allow requests" flow
// would silently abort in the desktop app while working in a normal browser.
//
// This bridge keeps both worlds honest: native builds get a real message box
// for yes/no questions and an in-app prompt host (PromptHost.tsx) for text
// input; the browser harness keeps the familiar window dialogs so the
// Chromium e2e behavior is unchanged. Nothing here grants model output any
// authority — it is pure UI plumbing.

import { confirm as nativeConfirm } from '@tauri-apps/plugin-dialog';

const NATIVE = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export async function confirmDialog(message: string): Promise<boolean> {
  if (NATIVE) return nativeConfirm(message, { title: 'Confirm' });
  return window.confirm(message);
}

interface PendingPrompt {
  message: string;
  defaultValue: string;
  resolve: (value: string | null) => void;
}
let pendingPrompt: PendingPrompt | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

/** Ask for one line of text. Resolves null when the author cancels. */
export function promptDialog(message: string, defaultValue = ''): Promise<string | null> {
  if (!NATIVE) return Promise.resolve(window.prompt(message, defaultValue));
  return new Promise((resolve) => {
    pendingPrompt = { message, defaultValue, resolve };
    emit();
  });
}

export function subscribePrompts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function currentPrompt(): PendingPrompt | null {
  return pendingPrompt;
}

export function answerPrompt(value: string | null): void {
  const p = pendingPrompt;
  pendingPrompt = null;
  emit();
  p?.resolve(value);
}
