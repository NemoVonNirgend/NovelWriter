// A caret is anchored by its surrounding text, never by an empty quote alone.
export interface TextBookmark {
  blockId: string | null; start: number; end: number; quote: string; prefix: string; suffix: string;
}
export function resolveBookmark(bookmark: TextBookmark, blocks: Array<{ uid: string; text: string }>): { blockId: string; start: number; end: number; relocated: boolean } | null {
  const matches = (text: string, at: number): boolean => at >= 0 && at + bookmark.quote.length <= text.length &&
    text.slice(at, at + bookmark.quote.length) === bookmark.quote &&
    text.slice(Math.max(0, at - bookmark.prefix.length), at) === bookmark.prefix &&
    text.slice(at + bookmark.quote.length, at + bookmark.quote.length + bookmark.suffix.length) === bookmark.suffix;
  if (!bookmark.quote && !bookmark.prefix && !bookmark.suffix) {
    // An empty paragraph has no textual context; its stable identity is sufficient
    // only while the paragraph is still empty. Never relocate it to arbitrary text.
    const empty = blocks.find(b => b.uid === bookmark.blockId && b.text === '');
    return empty ? { blockId: empty.uid, start: 0, end: 0, relocated: false } : null;
  }
  const original = blocks.find(b => b.uid === bookmark.blockId);
  if (original && matches(original.text, bookmark.start)) return { blockId: original.uid, start: bookmark.start, end: bookmark.start + bookmark.quote.length, relocated: false };
  const hits: Array<{ blockId: string; start: number; end: number; relocated: boolean }> = [];
  for (const block of blocks) {
    if (bookmark.quote) {
      for (let at = block.text.indexOf(bookmark.quote); at >= 0; at = block.text.indexOf(bookmark.quote, at + 1)) {
        if (matches(block.text, at)) hits.push({ blockId: block.uid, start: at, end: at + bookmark.quote.length, relocated: true });
      }
    } else {
      for (let at = 0; at <= block.text.length; at++) if (matches(block.text, at)) hits.push({ blockId: block.uid, start: at, end: at, relocated: true });
    }
  }
  return hits.length === 1 ? hits[0] : null;
}
