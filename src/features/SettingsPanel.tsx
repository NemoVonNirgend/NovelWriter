import {BookProofSettings} from './BookProofSettings';
import type {ProofPreferenceSession} from '../services/proofPreferenceSession';
import { useState } from 'react';
import type { Scene } from '../domain/types';
import type { AuthorWorkspace } from '../domain/workspace';
import { setAppPrefs, useAppPrefs, removeFromDictionary } from '../services/appPrefs';
import { ThemePicker } from './CustomizeUi';
import { DIALECTS, isEnglish } from '../proofreading/spelling';
import type { Dialect } from '../proofreading/spelling';

type Section = 'ai' | 'writing' | 'proofreading' | 'appearance' | 'book';
const SECTIONS: ReadonlyArray<[Section, string]> = [['ai', 'AI'], ['writing', 'Writing'], ['proofreading', 'Proofreading'], ['appearance', 'Appearance'], ['book', 'This book']];

interface Props {
  chatModel?:string;
  proofStore?:ProofPreferenceSession;
  native: boolean;
  busy: boolean;
  initial?: Section;
  /** The AI setup screen (services, keys, models, this book's permission). */
  ai?: React.ReactNode;
  /** Opens the Customize UI dialog (text size, page width, layout). */
  onCustomize?: () => void;
  /** Automatic backups (desktop app only). */
  backups?: { last: { at: number; path: string; folder: string } | null; backUpNow: () => Promise<void>; chooseFolder: () => Promise<void> };
  document: AuthorWorkspace;
  change: (f: (w: AuthorWorkspace) => void) => void;
  deletedScenes: Scene[];
  onRestoreScene: (sceneId: string) => void;
  onImport: () => void;
  onExportBook: () => void;
  onExportHtml: () => void;
  onExportMarkdown: () => Promise<void> | void;
  onExportJson: () => Promise<void> | void;
  onImportJson: () => Promise<void> | void;
  onBackup: () => Promise<void> | void;
}

/** Everything that is set up rather than written: AI, writing habits, proofreading, appearance and this book. Shown in the Settings dialog. */
export function SettingsPanel(p: Props) {
  const [section, setSection] = useState<Section>(p.initial ?? 'writing');
  const app = useAppPrefs();
  const [status, setStatus] = useState<string | null>(null);
  const pref = p.document.preferences;
  const set = (f: (d: AuthorWorkspace) => void) => p.change(f);
  const run = async (label: string, fn: () => Promise<void> | void) => {
    setStatus(null);
    try { await fn(); setStatus(`${label} — done.`); } catch (e) { setStatus(`${label} didn't finish: ${e instanceof Error ? e.message : String(e)}`); }
  };

  return <section className="settings-panel" aria-label="Settings">
    <div className="settings-body">
      <nav className="settings-nav" aria-label="Settings sections">
        {SECTIONS.map(([s, label]) => <button type="button" key={s} aria-current={section === s ? 'page' : undefined} onClick={() => setSection(s)}>{label}</button>)}
      </nav>
      <div className="settings-section">
        {section === 'ai' && <>{p.ai}<h3>Chat context and research</h3>
          <p className="muted">The full conversation is sent until you compact it. At 50% of the context window, a notice offers compaction; it never runs automatically.</p>
          <label>Context window for this model (tokens)<input type="number" min={4000} max={2000000} step={1000} value={app.contextWindows[p.chatModel??'']??(p.chatModel?.startsWith('glm-5.3')?1000000:128000)} onChange={e=>{const n=Number(e.target.value);if(p.chatModel&&Number.isSafeInteger(n)&&n>=4000&&n<=2000000)setAppPrefs({contextWindows:{...app.contextWindows,[p.chatModel]:n}});}} /></label>
          <p className="muted">Set this to your model’s supported context window. It controls the usage notice, not output tokens. Use /compact or Compact now to replace older model context with a summary.</p>
          <label className="check"><input type="checkbox" checked={app.webResearch} onChange={e=>setAppPrefs({webResearch:e.target.checked})} />Allow explicit web-search tool calls for research</label>
          <p className="muted">Web search uses a connected Z.ai Coding Plan search service when available. Only the required search query is sent. Web sources are shown separately from manuscript citations.</p>
        </>}
        {section === 'writing' && <div className="preferences-form">
          <h3>Starting a new novel</h3>
          <label className="check"><input type="checkbox" checked={app.showNewBookWelcome} onChange={e=>setAppPrefs({showNewBookWelcome:e.target.checked})} />Show the welcome when I create a new novel</label>
          <p className="muted">Begin each new novel with the fade-in introduction. Skipping a welcome dismisses only that novel’s introduction.</p>
          <h3>Writing goals and habits</h3>
          <label>Daily goal (words)<input type="number" min={0} max={100000} value={pref.daily_goal} onChange={e => { const v = Math.max(0, Math.min(10000000, Math.round(Number(e.target.value) || 0))); set(d => { d.preferences.daily_goal = v; }); }} /></label>
          <label>Book length goal (words)<input type="number" min={0} max={10000000} value={pref.target_words} onChange={e => { const v = Math.max(0, Math.min(10000000, Math.round(Number(e.target.value) || 0))); set(d => { d.preferences.target_words = v; }); }} /></label>
          <label>Line spacing<select value={pref.line_spacing} onChange={e => { const v = e.target.value as 'comfortable' | 'spacious'; set(d => { d.preferences.line_spacing = v; }); }}><option value="comfortable">Comfortable</option><option value="spacious">Spacious</option></select></label>
          <label className="check"><input type="checkbox" checked={pref.recognize_chapter_headings !== false} onChange={e => { const v = e.target.checked; set(d => { d.preferences.recognize_chapter_headings = v; }); }} />Turn a line like “Chapter 3” or “Prologue” into a heading when I press Enter</label>
          <label className="check"><input type="checkbox" checked={app.smartPunctuation} onChange={e => setAppPrefs({ smartPunctuation: e.target.checked })} />Curly quotes, em dashes (type --) and ellipses (type ...) as I type. Backspace undoes one.</label>
          <label className="check"><input type="checkbox" checked={pref.pause_help === true} onChange={e => { const v = e.target.checked; set(d => { d.preferences.pause_help = v; }); }} />If I stop typing for a minute, quietly offer help with the scene</label>
          <h3>How the assistant should edit</h3>
          <label className="check"><input type="checkbox" checked={pref.preserve_voice} onChange={e => { const v = e.target.checked; set(d => { d.preferences.preserve_voice = v; }); }} />Keep my voice — don't polish toward a generic style</label>
          <label className="check"><input type="checkbox" checked={pref.preserve_fragments} onChange={e => { const v = e.target.checked; set(d => { d.preferences.preserve_fragments = v; }); }} />Leave deliberate sentence fragments alone</label>
          <label>Feedback<select value={pref.feedback} onChange={e => { const v = e.target.value as 'requested' | 'chapter_end'; set(d => { d.preferences.feedback = v; }); }}><option value="requested">Only when I ask</option><option value="chapter_end">When I finish a chapter</option></select></label>
          <label>Anything else it should know<textarea rows={4} maxLength={12000} value={pref.custom_rules} placeholder="e.g. Keep dialogue terse. Don't explain the magic." onChange={e => { const v = e.target.value; set(d => { d.preferences.custom_rules = v; }); }} /></label>
        </div>}

        {section === 'book' && <>
          <h3>Bring writing in</h3>
          <div className="button-row"><button type="button" disabled={p.busy} onClick={p.onImport}>Import Word, Markdown or text…</button></div>
          <h3>Export</h3>
          <div className="button-row">
            <button type="button" disabled={p.busy} onClick={p.onExportBook}>Word, EPUB or print…</button>
            <button type="button" disabled={p.busy} onClick={p.onExportHtml}>Printable page…</button>
            {p.native && <button type="button" disabled={p.busy} onClick={() => void run('Markdown export', p.onExportMarkdown)}>Markdown…</button>}
          </div>
          <p className="muted">Exports contain your prose only — not your notes or the assistant's records.</p>
          {p.native && <><h3>Backups</h3>
            <div className="button-row">
              <button type="button" disabled={p.busy} onClick={() => void run('Backup', p.onBackup)}>Back up this book…</button>
              <button type="button" disabled={p.busy} onClick={() => void run('Full export', p.onExportJson)}>Full export (keeps everything)…</button>
              <button type="button" disabled={p.busy} onClick={() => void run('Import', p.onImportJson)}>Open a full export as a new book…</button>
            </div></>}
          {p.backups && <><h3>Automatic backups</h3>
            <label className="check"><input type="checkbox" checked={app.autoBackup} onChange={e => setAppPrefs({ autoBackup: e.target.checked })} />Keep automatic backups of my books on this computer</label>
            <p className="muted">A dated copy is made when a book has changed: every 20 minutes while it is open, and when you close it. Old copies are removed so only the newest are kept. Your own manual backups are never touched.</p>
            <label>Copies to keep for each book<input type="number" min={1} max={100} value={app.backupKeep} onChange={e => { const n = Math.round(Number(e.target.value)); if (n >= 1 && n <= 100) setAppPrefs({ backupKeep: n }); }} /></label>
            <p className="muted">Kept in: {app.backupFolder || 'a “Backups” folder beside each book'}{p.backups.last ? ` (${p.backups.last.folder})` : ''}</p>
            <div className="button-row">
              <button type="button" disabled={p.busy} onClick={() => void run('Backup', p.backups!.backUpNow)}>Back up now</button>
              <button type="button" onClick={() => void p.backups!.chooseFolder()}>Choose folder…</button>
              {app.backupFolder && <button type="button" className="quiet" onClick={() => setAppPrefs({ backupFolder: '' })}>Use the folder beside the book</button>}
            </div>
            {p.backups.last && <p className="muted" role="status">Last automatic backup: {new Date(p.backups.last.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p>}
          </>}
          {p.deletedScenes.length > 0 && <><h3>Deleted scenes</h3><ul className="plain-list deleted-scenes" aria-label="Deleted scenes">{p.deletedScenes.map(s => <li key={s.scene_id}><span>{s.title}</span> <button type="button" onClick={() => p.onRestoreScene(s.scene_id)}>Restore</button></li>)}</ul></>}
          {status && <p className="muted" role="status">{status}</p>}
        </>}

        {section === 'proofreading' && <div className="preferences-form">
          <p className="muted">Defaults for this computer. Checked as you write, on this computer. Nothing is sent anywhere for these.</p>
          <label className="check"><input type="checkbox" checked={app.spelling} onChange={e => setAppPrefs({ spelling: e.target.checked })} /><span><span className="swatch spelling" aria-hidden="true" />Spelling</span></label>
          <label>Dictionary<select value={app.dialect} onChange={e => setAppPrefs({ dialect: e.target.value as Dialect })}>{DIALECTS.map(([d, label]) => <option key={d} value={d}>{label}</option>)}</select></label>
          {!isEnglish(app.dialect) && <p className="muted small" role="note">{app.dialect === 'off' ? 'Spelling is not checked. Use this for Chinese, Japanese, Hindi, Italian and any language without a dictionary here.' : 'Spelling is checked in this language.'} The grammar rules, the rare-word check and the AI-wording watch are written for English and are switched off. Smart quotes follow English habits; turn them off under Writing if your language uses other marks.</p>}
          <label className="check"><input type="checkbox" checked={app.grammar} onChange={e => setAppPrefs({ grammar: e.target.checked })} /><span><span className="swatch grammar" aria-hidden="true" />Grammar and punctuation</span></label>
          <label className="check"><input type="checkbox" checked={app.unusual} onChange={e => setAppPrefs({ unusual: e.target.checked })} /><span><span className="swatch unusual" aria-hidden="true" />Unusual words and phrasing that often reads as AI-written</span></label>
          <h3>After each save</h3>
          <label className="check"><input type="checkbox" checked={app.aiProofread} onChange={e => setAppPrefs({ aiProofread: e.target.checked })} /><span><span className="swatch ai" aria-hidden="true" />Ask the AI to catch what a dictionary can't, like a real word that's the wrong word</span></label>
          <p className="muted">Uses your proofreading model (AI tab → Advanced), or your main model. Only runs when the assistant is on for this book.</p>
          {app.dictionary.length > 0 && <><h3>Personal dictionary (all books on this computer)</h3>
            <ul className="plain-list dictionary-list" aria-label="Your dictionary">{app.dictionary.map(w => <li key={w}><span>{w}</span>
              <button type="button" className="quiet" aria-label={`Remove ${w}`} onClick={() => {try{removeFromDictionary(w);setStatus('Personal word removed.');}catch(e){setStatus(e instanceof Error?e.message:String(e));}}}>Remove</button></li>)}</ul></>}
        </div>}

        {section==='proofreading'&&<>{status&&<p role="status">{status}</p>}{p.proofStore&&<BookProofSettings store={p.proofStore} busy={p.busy}/>}</>}

        {section === 'appearance' && <>
          <ThemePicker />
          {p.onCustomize && <div className="button-row"><button type="button" onClick={p.onCustomize}>Customize UI…</button><span className="muted">Text size, typeface, page width and layout. Also under View.</span></div>}
        </>}
      </div>
    </div>
  </section>;
}
