import type { ProjectState } from './types';
import { htmlBlocks } from './bookExport';
import type { TiptapNode } from './editorProjection';
import { parseDoc, plainTextFromDoc, validateDocumentProfile } from './editorProjection';
import { id, sortedScenes } from './workspace';
export interface ImportedScene {
    scene_id: string;
    title: string;
    head_json: string;
}
export interface ImportedChapter {
    chapter_id: string;
    title: string;
    scenes: ImportedScene[];
}
export interface ManuscriptPlan {
    chapters: ImportedChapter[];
}
export function validateManuscriptPlan(plan: ManuscriptPlan): void {
    if (!plan || !Array.isArray(plan.chapters) || !plan.chapters.length || plan.chapters.length > 300 || JSON.stringify(plan).length > 8000000)
        throw new Error('Import must contain 1–300 chapters and stay below the size limit.');
    const seen = new Set<string>();
    let count = 0;
    const identify = (uid: unknown) => { if (typeof uid !== 'string' || !uid || uid.length > 200 || seen.has(uid))
        throw new Error('Duplicate or invalid import identity.'); seen.add(uid); };
    for (const c of plan.chapters) {
        identify(c.chapter_id);
        if (typeof c.title !== 'string' || c.title.length > 500 || !Array.isArray(c.scenes) || !c.scenes.length)
            throw new Error('Invalid chapter.');
        for (const s of c.scenes) {
            count++;
            identify(s.scene_id);
            if (typeof s.title !== 'string' || s.title.length > 500 || typeof s.head_json !== 'string')
                throw new Error('Invalid scene.');
            const doc = parseDoc(s.head_json);
            if (!doc || validateDocumentProfile(doc).length)
                throw new Error('Unsupported imported document.');
            for (const b of doc.content ?? [])
                identify(b.attrs?.id);
        }
    }
    if (count > 1000)
        throw new Error('Import at most 1,000 scenes at once.');
}
/** Deterministic import: chapter headings and scene breaks become structure.
 * Body markup remains literal; no unsupported formatting is silently discarded. */
export function parseManuscript(text: string, detectHeadings = true): ManuscriptPlan {
    if (text.length > 2000000 || text.includes('\0'))
        throw new Error('Choose UTF-8 prose below 2,000,000 characters.');
    const plan: ManuscriptPlan = { chapters: [] };
    let chapter: ImportedChapter = { chapter_id: id(), title: 'Imported chapter', scenes: [] };
    let title = 'Scene 1', paragraph: string[] = [], blocks: TiptapNode[] = [];
    const paragraphEnd = () => { if (!paragraph.length)
        return; const content: TiptapNode[] = []; paragraph.forEach((line, i) => { if (i)
        content.push({ type: 'hardBreak' }); if (line)
        content.push({ type: 'text', text: line }); }); blocks.push({ type: 'paragraph', attrs: { id: id() }, content }); paragraph = []; };
    const sceneEnd = () => { paragraphEnd(); if (blocks.length) {
        chapter.scenes.push({ scene_id: id(), title, head_json: JSON.stringify({ type: 'doc', content: blocks }) });
        blocks = [];
    } title = `Scene ${chapter.scenes.length + 1}`; };
    const chapterEnd = () => { sceneEnd(); if (chapter.scenes.length)
        plan.chapters.push(chapter); };
    for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
        const trimmed = line.trim();
        if (detectHeadings && /^(?:\*\s*){3}$|^---$|^#\s*#\s*#$/.test(trimmed)) {
            sceneEnd();
            continue;
        }
        const heading = detectHeadings && (trimmed.match(/^#\s+(.+)$/)?.[1] ?? (/^(?:chapter\s+(?:\d+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten)\b[^\n]*|prologue|epilogue)$/i.test(trimmed) ? trimmed : null));
        if (heading) {
            chapterEnd();
            chapter = { chapter_id: id(), title: heading.slice(0, 500), scenes: [] };
            title = 'Scene 1';
            continue;
        }
        const sceneTitle = detectHeadings ? trimmed.match(/^##\s+(.+)$/)?.[1] : undefined;
        if (sceneTitle) {
            sceneEnd();
            if (sceneTitle)
                title = sceneTitle.slice(0, 500);
            continue;
        }
        if (!trimmed)
            paragraphEnd();
        else
            paragraph.push(line);
    }
    chapterEnd();
    if (!plan.chapters.length)
        throw new Error('No prose was found.');
    validateManuscriptPlan(plan);
    return plan;
}
const escapeHtml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
function inlineHtml(node: TiptapNode): string {
    if (node.type === 'hardBreak')
        return '<br>';
    let text = escapeHtml(node.text ?? '');
    for (const mark of node.marks ?? [])
        text = mark.type === 'bold' ? `<strong>${text}</strong>` : mark.type === 'italic' ? `<em>${text}</em>` : mark.type === 'underline' ? `<u>${text}</u>` : mark.type === 'strike' ? `<s>${text}</s>` : mark.type === 'code' ? `<code>${text}</code>` : text;
    return text;
}
export function printableManuscript(state: ProjectState): string {
    const ordered = sortedScenes(state);
    const body = state.chapters.filter(c => !c.deleted).sort((a, b) => a.order_index - b.order_index).map(c => `<section class="chapter"><h1>${escapeHtml(c.title)}</h1>` + ordered.filter(s => s.chapter_id === c.chapter_id).map((s, i) => `${i ? '<p class="scene-break">* * *</p>' : ''}` + htmlBlocks(parseDoc(s.head_json ?? '')?.content ?? [], inlineHtml)).join('') + '</section>').join('');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${escapeHtml(state.project.name)}</title><style>body{max-width:38rem;margin:3rem auto;padding:0 1rem;font:12pt/2 Georgia,serif;color:#111;background:white}h1{text-align:center;font-size:18pt;margin:3rem 0}p{margin:0;text-indent:1.4em;orphans:3;widows:3}.scene-break{text-align:center;text-indent:0;margin:1.5rem}h2,h3{text-indent:0}.center{text-align:center;text-indent:0}.right{text-align:right;text-indent:0}blockquote{margin:1.5rem 3rem}blockquote p{text-indent:0} @media print{@page{margin:1in}body{max-width:none;margin:0;padding:0}.chapter{break-before:page}.chapter:first-child{break-before:auto}}</style></head><body><header><h1>${escapeHtml(state.project.name)}</h1></header>${body}</body></html>`;
}
export function importWordCount(plan: ManuscriptPlan): number { return plan.chapters.flatMap(c => c.scenes).reduce((n, s) => n + (plainTextFromDoc(JSON.parse(s.head_json)).match(/\S+/g)?.length ?? 0), 0); }
