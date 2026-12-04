import { importDocx } from '../domain/docxImport';
import { useEffect, useRef, useState } from 'react';
import { importWordCount, parseManuscript } from '../domain/manuscriptTransfer';
import type { ManuscriptPlan } from '../domain/manuscriptTransfer';
export function ManuscriptImport({ onAppend, onClose, initialFile }: {
    onAppend: (plan: ManuscriptPlan) => Promise<void>;
    onClose: () => void;
    /** A file dropped elsewhere (e.g. into the assistant chat). */
    initialFile?: File | null;
}) {
    const [richWarnings,setRichWarnings]=useState<string[]>([]);
    const [richAccepted,setRichAccepted]=useState(false);
    const [richName,setRichName]=useState('');
    const [text, setText] = useState(''), [detect, setDetect] = useState(true), [plan, setPlan] = useState<ManuscriptPlan | null>(null), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false);
    const parse = () => { try {
        setPlan(parseManuscript(text, detect));
        setError(null);
    }
    catch (e) {
        setPlan(null);setError(String(e));
    } };
    const load = async (f: File) => { try {
        setRichWarnings([]);setRichAccepted(false);setRichName('');setPlan(null);setError(null);
        if(f.size>32*1024*1024)throw new Error('Import files up to 32 MiB; split a larger manuscript in a copy first.');
        if(f.name.toLowerCase().endsWith('.docx')){
          setBusy(true);const parsed=await importDocx(new Uint8Array(await f.arrayBuffer()),detect);setPlan(parsed.plan);setText('');setRichName(f.name);setRichWarnings(parsed.warnings);setError(null);return;
        }
        if (f.size > 8000000)
            throw new Error('The file is too large.');
        const value = await f.text();
        setText(value);
        // Show the structure straight away; editing the text clears it.
        try { setPlan(parseManuscript(value, detect)); } catch { setPlan(null); }
    }
    catch (err) {
        setError(err instanceof Error ? err.message : String(err));
    } finally {setBusy(false);} };
    const loadedInitial = useRef(false);
    useEffect(() => { if (initialFile && !loadedInitial.current) { loadedInitial.current = true; void load(initialFile); } });
    const append = async () => { if (!plan)
        return; setBusy(true); try {
        await onAppend(plan);
        onClose();
    }
    catch (e) {
        setError(String(e));
    }
    finally {
        setBusy(false);
    } };
    return <div className="overlay"><section className="overlay-card import-manuscript" role="dialog" aria-modal="true" aria-label="Import manuscript"><header className="overlay-header"><h2>Bring in existing writing</h2><button type="button" disabled={busy} onClick={onClose}>Cancel</button></header><p>Word (.docx), Markdown or plain text. Check the chapters below, then add them after your existing writing. Nothing you already wrote is replaced.</p><details className="muted"><summary>What comes across</summary><p>Paragraphs, headings, bold, italic, underline, strikethrough, centred or right-aligned text, block quotes and line breaks. Files with tables, tracked changes, images, footnotes or comments are turned away rather than half-imported. Keep your original file.</p></details>
    <input disabled={busy} type="file" accept=".txt,.md,.markdown,.docx" aria-label="Choose a file to import" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) await load(f); }}/>
    {richName&&<p>DOCX preview: {richName}. Choose the file again to change heading-detection settings.</p>}
    <label><input type="checkbox" checked={detect} disabled={busy} onChange={e => { setDetect(e.target.checked); setPlan(null);setRichName(''); }}/>Recognize # chapter headings, Chapter N, Prologue/Epilogue, ## scene titles, and *** scene breaks</label>
    <textarea rows={8} value={text} disabled={busy} onChange={e => { setText(e.target.value); setPlan(null);setRichName('');setRichWarnings([]); }} aria-label="Manuscript to import"/>
    <button type="button" disabled={busy || !text.trim()} onClick={parse}>Preview structure</button>
    {richWarnings.length>0&&<div className="notice"><strong>Import conversions to review</strong><ul>{richWarnings.map(w=><li key={w}>{w}</li>)}</ul><label><input type="checkbox" checked={richAccepted} onChange={e=>setRichAccepted(e.target.checked)}/>I accept these listed conversions; keep my original DOCX unchanged.</label></div>}
    {plan && <div className="import-preview"><p>{plan.chapters.length} chapters · {plan.chapters.reduce((n, c) => n + c.scenes.length, 0)} scenes · approximately {importWordCount(plan).toLocaleString()} words</p><ol>{plan.chapters.map(c => <li key={c.chapter_id}><strong>{c.title}</strong><ul>{c.scenes.map(s => <li key={s.scene_id}>{s.title}</li>)}</ul></li>)}</ol><button type="button" disabled={busy||(richWarnings.length>0&&!richAccepted)} onClick={() => void append()}>Append these chapters atomically</button></div>}
    {error && <p role="alert">{error}</p>}{busy && <p role="status">Reading or saving the manuscript…</p>}
  </section></div>;
}
