import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { ProjectState } from '../domain/types';
import type { AuthorWorkspace } from '../domain/workspace';
import { attachedLorebooks, EVERYTHING, isLorebookName, lorebookEntries, lorebookFileName, lorebookFromAnswer, lorebookFromRecords, lorebookTitle, sameLorebookText } from '../domain/lorebooks';
import type { LorebookChoice } from '../domain/lorebooks';

interface LorebookFile { name: string; path: string; modified_ms: number; bytes: number }
interface Props {
  native: boolean;
  /** The author's book folder ('' means Documents). Lorebooks live in its `Lorebooks` folder. */
  folder: string;
  state: ProjectState;
  document: AuthorWorkspace;
  /** Whether the assistant can be asked right now. */
  assistant: boolean;
  /** An answer from the chat the author chose to save as a lorebook. */
  answer: string | null;
  busy: boolean;
  onAttach: (file: File) => Promise<void>;
  onUpdate: (documentId: string, file: File) => Promise<void>;
  onDetach: (documentId: string) => Promise<void>;
  /** Ask the assistant to write a lorebook on a subject (continues in the chat). */
  onAsk: (topic: string) => void;
  onClose: () => void;
}
const asFile = (name: string, text: string) => new File([text], name, { type: 'text/markdown' });
const problem = (e: unknown, fallback: string) => e instanceof Error ? e.message : typeof e === 'string' ? e.replace(/^\w+:\s*/, '') : fallback;

/** Book → Lorebooks…: attach knowledge files to this book, and make new ones. */
export function Lorebooks(p: Props) {
  const [files, setFiles] = useState<LorebookFile[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [name, setName] = useState(p.answer ? '' : `${p.state.project.name} story records`);
  const [topic, setTopic] = useState('');
  const [choice, setChoice] = useState<LorebookChoice>(EVERYTHING);
  const [attachAfter, setAttachAfter] = useState(true);
  const card = useRef<HTMLElement | null>(null);
  const attached = attachedLorebooks(p.document);
  const off = p.busy || working;

  const refresh = useCallback(async () => {
    if (!p.native) return;
    try { setFiles(await invoke<LorebookFile[]>('list_lorebooks', { folder: p.folder || null })); } catch { setFiles([]); }
  }, [p.native, p.folder]);
  useEffect(() => { card.current?.focus(); void refresh(); }, [refresh]);

  const run = async (action: () => Promise<string | void>) => {
    setError(null); setMessage(null); setWorking(true);
    try { const said = await action(); if (said) setMessage(said); } catch (e) { setError(problem(e, 'That did not work. Nothing was changed.')); } finally { setWorking(false); }
  };
  const fileFor = (title: string) => files.find(f => f.name.toLowerCase() === title.toLowerCase());
  const attachPath = (f: LorebookFile) => run(async () => {
    await p.onAttach(asFile(`${f.name}.lorebook.md`, await invoke<string>('read_lorebook', { path: f.path })));
    return `“${f.name}” is attached. The assistant will read it when checking this book.`;
  });
  const attachPicked = (file: File) => run(async () => {
    if (!isLorebookName(file.name)) throw new Error('Choose a lorebook file (its name ends in .lorebook.md). Other notes can be added with Attach in the chat.');
    if (attached.some(a => a.reference.name.toLowerCase() === file.name.toLowerCase())) throw new Error('A lorebook with that name is already attached. Use “Update from file” to bring in a newer copy.');
    await p.onAttach(file);
    return `“${lorebookTitle(file.name)}” is attached. The assistant will read it when checking this book.`;
  });
  const update = (documentId: string, current: string, file: () => Promise<File>) => run(async () => {
    const next = await file();
    if (sameLorebookText(await next.text(), current)) return 'Already up to date.';
    await p.onUpdate(documentId, next);
    return 'Updated from the file. The earlier version is kept in the reference library.';
  });
  /** Saves into the Lorebooks folder (desktop) or as a download (preview). */
  const save = async (title: string, text: string, attach: boolean) => {
    const fileName = lorebookFileName(title);
    if (p.native) {
      try { await invoke<string>('write_lorebook', { folder: p.folder || null, name: title, contents: text, overwrite: false }); }
      catch (e) {
        if (!/already exists/.test(String(e))) throw e;
        throw new Error(`There is already a lorebook called “${lorebookTitle(fileName)}”. Choose another name, so the existing one is not replaced.`);
      }
      await refresh();
    } else {
      const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown' })), a = document.createElement('a');
      a.href = url; a.download = fileName; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    const already = attached.find(a => a.reference.name.toLowerCase() === fileName.toLowerCase());
    if (attach) { if (already) await p.onUpdate(already.document_id, asFile(fileName, text)); else await p.onAttach(asFile(fileName, text)); }
    return `Saved “${lorebookTitle(fileName)}” (${lorebookEntries(text)} ${lorebookEntries(text) === 1 ? 'entry' : 'entries'})${p.native ? ' in your Lorebooks folder' : ' as a download'}${attach ? ' and attached it to this book' : ''}.`;
  };
  const unattached = files.filter(f => !attached.some(a => a.title.toLowerCase() === f.name.toLowerCase()));

  return <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) p.onClose(); }}>
    <section ref={card} tabIndex={-1} className="overlay-card snapshots-dialog" role="dialog" aria-modal="true" aria-label="Lorebooks"
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); p.onClose(); } }}>
      <header className="overlay-header"><h2>Lorebooks</h2><button type="button" onClick={p.onClose}>Done</button></header>
      <div className="snapshots-body lorebooks">
        <p className="muted">A lorebook is a plain text file of things that are true: how a world, a trade or a machine works, or the people and places of an earlier book. Attach one and the assistant checks your writing against it, quoting the entry. The same file can be attached to any number of books.</p>
        {message && <p role="status">{message}</p>}
        {error && <p className="error-text" role="alert">{error}</p>}

        {p.answer !== null && <section aria-label="Save the assistant’s answer">
          <h3>Save the assistant’s answer as a lorebook</h3>
          <p className="muted small">{lorebookEntries(p.answer)} {lorebookEntries(p.answer) === 1 ? 'entry' : 'entries'}. The file says it was written by the AI, so check anything your plot depends on.</p>
          <form className="lorebook-row" onSubmit={e => { e.preventDefault(); void run(() => save(name, lorebookFromAnswer(name, p.answer!), attachAfter)); }}>
            <input aria-label="Name for this lorebook" placeholder="Name, such as Street racing" maxLength={120} value={name} onChange={e => setName(e.target.value)} />
            <label className="check"><input type="checkbox" checked={attachAfter} onChange={e => setAttachAfter(e.target.checked)} />Attach to this book</label>
            <button type="submit" className="primary" disabled={off || !name.trim()}>Save lorebook</button>
          </form>
        </section>}

        <section aria-label="Attached to this book">
          <h3>Attached to this book</h3>
          {attached.length === 0 ? <p className="empty-state">No lorebooks are attached yet.</p> : <ul className="lorebook-list">{attached.map(a => { const onDisk = fileFor(a.title); return <li key={a.document_id}>
            <span><strong>{a.title}</strong><span className="muted"> · {a.entries} {a.entries === 1 ? 'entry' : 'entries'}{a.reference.revision > 1 ? ` · version ${a.reference.revision}` : ''}</span></span>
            <span className="button-row">
              {onDisk && <button type="button" disabled={off} onClick={() => void update(a.document_id, a.reference.text, async () => asFile(a.reference.name, await invoke<string>('read_lorebook', { path: onDisk.path })))}>Update from file</button>}
              {!onDisk && <label className="attach file-pick small">Update from file…<input type="file" accept=".md" disabled={off} aria-label={`Update ${a.title} from a file`} onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void update(a.document_id, a.reference.text, async () => asFile(a.reference.name, await f.text())); }} /></label>}
              <button type="button" className="quiet" disabled={off} aria-label={`Detach ${a.title}`} onClick={() => void run(async () => { await p.onDetach(a.document_id); return `“${a.title}” is detached. The file itself is untouched, and you can attach it again.`; })}>Detach</button>
            </span>
          </li>; })}</ul>}
        </section>

        <section aria-label="Lorebooks you can attach">
          <h3>{p.native ? 'In your Lorebooks folder' : 'Attach a lorebook'}</h3>
          {p.native && (unattached.length === 0 ? <p className="empty-state">{files.length ? 'Every lorebook in the folder is attached.' : 'No lorebook files yet. Make one below, or put any .lorebook.md file in the Lorebooks folder beside your books.'}</p>
            : <ul className="lorebook-list">{unattached.map(f => <li key={f.path} title={f.path}><span><strong>{f.name}</strong><span className="muted"> · {new Date(f.modified_ms).toLocaleDateString()}</span></span>
              <button type="button" disabled={off} aria-label={`Attach ${f.name}`} onClick={() => void attachPath(f)}>Attach</button></li>)}</ul>)}
          <label className="attach file-pick">Attach a lorebook from somewhere else…<input type="file" accept=".md" disabled={off} onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void attachPicked(f); }} /></label>
        </section>

        <section aria-label="Make a lorebook">
          <h3>Make a lorebook</h3>
          <form className="lorebook-make" aria-label="From this book’s story records" onSubmit={e => { e.preventDefault(); void run(() => save(name, lorebookFromRecords(name, p.state, p.document, choice), false)); }}>
            <strong>From this book’s story records</strong>
            <p className="muted small">For a sequel or a shared world: the people, places, things and your own notes from this book, with your corrections, as one file to attach to the next book.</p>
            <div className="lorebook-row">
              {p.answer === null && <input aria-label="Name for the story records lorebook" maxLength={120} value={name} onChange={e => setName(e.target.value)} />}
              {([['people', 'People'], ['places', 'Places'], ['things', 'Things'], ['notes', 'Rules and notes']] as const).map(([key, label]) => <label key={key} className="check"><input type="checkbox" checked={choice[key]} onChange={e => setChoice({ ...choice, [key]: e.target.checked })} />{label}</label>)}
              {p.answer === null && <button type="submit" disabled={off || !name.trim() || !Object.values(choice).some(Boolean)}>Save story records</button>}
            </div>
          </form>
          <form className="lorebook-make" aria-label="Ask the assistant to write one" onSubmit={e => { e.preventDefault(); if (topic.trim()) p.onAsk(topic.trim()); }}>
            <strong>Ask the assistant to write one</strong>
            <p className="muted small">Name a subject, such as “how street racing cars are built and raced”. The answer appears in the chat with a “Save as lorebook” button. It comes from the AI’s general knowledge, not from research, so treat it as a first draft to check.</p>
            <div className="lorebook-row">
              <input aria-label="Subject for a new lorebook" placeholder="A subject you want checked against" maxLength={300} value={topic} onChange={e => setTopic(e.target.value)} />
              <button type="submit" disabled={off || !topic.trim() || !p.assistant} title={p.assistant ? undefined : 'Turn the assistant on in Settings → AI first'}>Ask</button>
            </div>
            {!p.assistant && <p className="muted small">The assistant is off for this book (Settings → AI).</p>}
          </form>
        </section>
      </div>
    </section>
  </div>;
}
