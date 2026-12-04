// Draft-scoped editing proposals. A changed document requires a new capture;
// this first slice deliberately never guesses where stale offsets moved.
export const MAX_SELECTION_CHARS = 4_000;
export const MAX_REPLACEMENT_CHARS = 8_000;
export type RevisionIntent = 'clarify' | 'tighten' | 'subtext' | 'mechanics';
export interface SelectionCapture {
  requestId: string; sessionKey: string; documentJson: string;
  blockId: string; from: number; to: number; original: string;
}
export function captureSelection(input: Omit<SelectionCapture, 'requestId'>): SelectionCapture {
  if (!input.sessionKey || !input.blockId || !Number.isInteger(input.from) || !Number.isInteger(input.to) ||
      input.from < 0 || input.to <= input.from || !input.original.trim() || input.original.length > MAX_SELECTION_CHARS) {
    throw new Error('Select 1 to 4,000 characters across supported paragraphs or headings.');
  }
  return Object.freeze({ ...input, requestId: crypto.randomUUID() });
}
export function checkSelection(capture: SelectionCapture, current: { sessionKey: string; documentJson: string; editable: boolean }): string | null {
  if (!current.editable) return 'Finish the pending scene operation before accepting a revision.';
  if (capture.sessionKey !== current.sessionKey) return 'This proposal belongs to another scene session. Select the passage again.';
  if (capture.documentJson !== current.documentJson) return 'The draft changed after this selection was captured. Select the passage again; nothing has been replaced.';
  return null;
}
export function checkReplacement(text: string): string | null {
  if (!text.trim()) return 'The alternative is empty. Delete prose directly in the editor instead.';
  if (text.length > MAX_REPLACEMENT_CHARS) return 'The alternative exceeds the 8,000-character limit.';
  if (text.includes('\u0000')) return 'The alternative contains an unsupported null character.';
  return null;
}
// UI comparison without inserting model-generated HTML. Only a shared prefix
// and suffix are collapsed; the changed middle remains plain React text.
export function compareTexts(before: string, after: string): { prefix: string; removed: string; added: string; suffix: string } {
  const a = Array.from(before); const b = Array.from(after);
  let start = 0; while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0; while (end < a.length - start && end < b.length - start && a[a.length - end - 1] === b[b.length - end - 1]) end++;
  return { prefix: a.slice(0, start).join(''), removed: a.slice(start, a.length - end).join(''),
    added: b.slice(start, b.length - end).join(''), suffix: end ? a.slice(a.length - end).join('') : '' };
}
