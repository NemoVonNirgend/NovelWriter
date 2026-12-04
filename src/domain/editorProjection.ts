// Canonical projection between Tiptap editor JSON and durable text.
// The editor JSON is canonical content; plain text, blocks, and word counts are
// derived (docs/02). Block identity comes from the UniqueID extension attribute.

export interface TiptapNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: TiptapNode[];
  text?: string;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
}

export interface Block {
  uid: string;
  /** Block type heading level folded in for presentation (e.g. 'h2'). */
  kind: 'p' | 'h1' | 'h2' | 'h3';
  /** UTF-16 text of the block (all descendant text joined). */
  text: string;
}

export const UID_ATTR = 'id';

function nodeText(node: TiptapNode): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  if (!node.content) return '';
  return node.content.map(nodeText).join('');
}

function blockKind(node: TiptapNode): Block['kind'] {
  if (node.type === 'heading') {
    const level = Number(node.attrs?.level ?? 2);
    if (level === 1) return 'h1';
    if (level === 3) return 'h3';
    return 'h2';
  }
  return 'p';
}

/** Top-level editor nodes become blocks with stable uids. */
export function blocksFromDoc(doc: TiptapNode): Block[] {
  const out: Block[] = [];
  for (const node of doc.content ?? []) {
    if (node.type === 'doc') continue;
    const uid = typeof node.attrs?.[UID_ATTR] === 'string' ? (node.attrs[UID_ATTR] as string) : '';
    out.push({ uid, kind: blockKind(node), text: nodeText(node) });
  }
  return out;
}

// The intentional document profile: prose scenes. Anything outside this set is
// rejected by validateDocumentProfile before persistence (mirrored in Rust).
const SUPPORTED_TOP_LEVEL = new Set(['paragraph', 'heading']);
const SUPPORTED_INLINE = new Set(['text', 'hardBreak']);
const SUPPORTED_MARKS = new Set(['bold', 'italic', 'underline', 'strike', 'code']);

export interface DocProfileIssue {
  path: string;
  problem: string;
}

/** Validate the supported document shape: known nodes only, unique non-empty
 *  block ids on every top-level paragraph/heading. Returns issues (empty =
 *  valid). This is the TS half of the native boundary check. */
export function validateDocumentProfile(doc: TiptapNode): DocProfileIssue[] {
  const issues: DocProfileIssue[] = [];
  const seenIds = new Set<string>();
  const walk = (node: TiptapNode, path: string) => {
    for (const mark of node.marks ?? []) {
      if (!SUPPORTED_MARKS.has(mark.type)) {
        issues.push({ path: `${path}.mark`, problem: `unsupported mark "${mark.type}"` });
      }
    }
    // Only the ROOT is 'doc' (validated separately); a nested doc below the
    // root lands here and is rejected as an unsupported/ nested block.
    if (SUPPORTED_TOP_LEVEL.has(node.type)) {
      if (node.type === 'heading') {
        const level = Number(node.attrs?.level ?? 2);
        if (!Number.isInteger(level) || level < 1 || level > 6) {
          issues.push({ path, problem: `invalid heading level ${node.attrs?.level}` });
        }
      }
      // Optional block formatting: alignment on any block, quotation on a paragraph.
      const align = node.attrs?.align, quote = node.attrs?.quote;
      if (align !== undefined && align !== null && align !== 'center' && align !== 'right') issues.push({ path, problem: `invalid alignment ${JSON.stringify(align)}` });
      if (quote !== undefined && quote !== null && typeof quote !== 'boolean') issues.push({ path, problem: 'invalid quote flag' });
      if (quote === true && node.type !== 'paragraph') issues.push({ path, problem: 'only a paragraph can be a block quote' });
      const uid = node.attrs?.[UID_ATTR];
      if (typeof uid !== 'string' || uid.length === 0) {
        issues.push({ path, problem: `${node.type} is missing its stable id` });
      } else if (seenIds.has(uid)) {
        issues.push({ path, problem: `duplicate block id "${uid}"` });
      } else {
        seenIds.add(uid);
      }
    } else {
      issues.push({ path, problem: `unsupported node "${node.type}" (supported: ${[...SUPPORTED_TOP_LEVEL].join(', ')})` });
      return;
    }
    if (node.content !== undefined && !Array.isArray(node.content)) {
      issues.push({ path: `${path}.content`, problem: 'content must be an array' });
      return issues;
    }
    for (const child of node.content ?? []) {
      if (child.type === 'text' && typeof child.text !== 'string') {
        issues.push({ path: `${path}/text`, problem: 'text must be a string' });
      }
      if (child.type === 'heading' || child.type === 'paragraph' || child.type === 'doc') {
        issues.push({ path: `${path}/${child.type}`, problem: `nested block "${child.type}" inside a block` });
      }
      if (!SUPPORTED_INLINE.has(child.type)) {
        issues.push({ path: `${path}/${child.type}`, problem: `unsupported inline node "${child.type}"` });
      }
      for (const mark of child.marks ?? []) {
        if (!SUPPORTED_MARKS.has(mark.type)) {
          issues.push({ path: `${path}/${child.type}.mark`, problem: `unsupported mark "${mark.type}"` });
        }
      }
    }
  };
  if (doc.type !== 'doc') issues.push({ path: '$', problem: `root must be "doc", got "${doc.type}"` });
  else if (!Array.isArray(doc.content)) issues.push({ path: '$.content', problem: 'doc content must be an array' });
  else (doc.content).forEach((child, i) => walk(child, `$.content[${i}]`)); // root doc handled here; nested docs are rejected
  return issues;
}

/** Inline text within one block; hardBreak is a meaningful line break. */
export function inlineTextOf(node: TiptapNode): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  return (node.content ?? []).map(inlineTextOf).join('');
}

export function docFromBlocks(blocks: Block[]): TiptapNode {
  return {
    type: 'doc',
    content: blocks.map((b) => ({
      type: b.kind === 'p' ? 'paragraph' : 'heading',
      attrs: { ...(b.kind !== 'p' ? { level: b.kind === 'h1' ? 1 : b.kind === 'h3' ? 3 : 2 } : {}), [UID_ATTR]: b.uid },
      content: b.text ? [{ type: 'text', text: b.text }] : [],
    })),
  };
}

/** Canonical plain-text projection: blocks joined by one blank line. */
export function blocksToPlainText(blocks: Block[]): string {
  return blocks.map((b) => b.text).join('\n\n');
}

export function plainTextFromDoc(doc: TiptapNode): string {
  return blocksToPlainText(blocksFromDoc(doc));
}

export function parseDoc(headJson: string | null | undefined): TiptapNode | null {
  if (!headJson) return null;
  try {
    const parsed = JSON.parse(headJson) as TiptapNode;
    return parsed?.type === 'doc' ? parsed : null;
  } catch {
    return null;
  }
}

export function wordCount(plainText: string): number {
  const trimmed = plainText.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

/** Fresh ID when a block lacks one (e.g. nodes created outside the editor). */
export function ensureBlockIds(doc: TiptapNode, makeId: () => string): { doc: TiptapNode; changed: boolean } {
  let changed = false;
  const walk = (node: TiptapNode): TiptapNode => {
    if ((node.type === 'paragraph' || node.type === 'heading') && typeof node.attrs?.[UID_ATTR] !== 'string') {
      changed = true;
      return { ...node, attrs: { ...node.attrs, [UID_ATTR]: makeId() }, content: node.content?.map(walk) };
    }
    if (node.content) return { ...node, content: node.content.map(walk) };
    return node;
  };
  return { doc: walk(doc), changed };
}

/** Block formatting readers shared by every export. */
export type BlockAlign = 'center' | 'right';
export const blockAlign = (node: TiptapNode): BlockAlign | null => node.attrs?.align === 'center' || node.attrs?.align === 'right' ? node.attrs.align : null;
export const isBlockQuote = (node: TiptapNode): boolean => node.type === 'paragraph' && node.attrs?.quote === true;
