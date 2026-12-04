import { useEffect, useRef, useState } from 'react';
import type { BookFormat, BookMetadata, CoverImage, ExportTheme, PageSize, SceneBreak } from '../domain/bookExport';
import { coverImage, EXPORT_THEMES, PAGE_SIZES, SCENE_BREAKS, validateBookMetadata } from '../domain/bookExport';
import type { Publication } from '../domain/documentation';
import { emptyPublication } from '../domain/documentation';

const FORMATS: ReadonlyArray<readonly [BookFormat, string, string]> = [
  ['docx', 'Word reading copy (.docx)', 'For beta readers and editors. Your editor can mark it up with Track Changes and you can import those changes back.'],
  ['manuscript', 'Word, standard manuscript format (.docx)', 'For agents and publishers: 12-point Times New Roman, double spaced, running header with page numbers, title page with a word count, “#” between scenes.'],
  ['epub', 'EPUB 3 ebook (.epub)', 'A reflowable ebook with a title page, contents, your front and back matter and an optional cover.'],
  ['print', 'Pages for print or PDF (.html)', 'A print layout at the page size you choose. Open the file in a browser and print it, or choose “Save as PDF” there.'],
];

/** Book → Word, EPUB or print…: one place for every reading copy. What you type here
 *  is remembered with the book (except the cover image) and never becomes part
 *  of the manuscript. */
export function BookExport({ title, publication, onExport, onClose }: {
  title: string;
  /** What was used last time, if anything. */
  publication?: Publication;
  onExport: (format: BookFormat, metadata: BookMetadata, remember: Publication) => Promise<void>;
  onClose: () => void;
}) {
  const [format, setFormat] = useState<BookFormat>('docx');
  const [bookTitle, setBookTitle] = useState(title);
  const [p, setP] = useState<Publication>(publication ?? emptyPublication());
  const [cover, setCover] = useState<{ name: string; image: CoverImage } | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const card = useRef<HTMLElement | null>(null);
  useEffect(() => { card.current?.focus(); }, []);
  const set = <K extends keyof Publication>(key: K, value: Publication[K]) => setP(old => ({ ...old, [key]: value }));
  const paged = format === 'epub' || format === 'print', matter = format !== 'manuscript';

  const metadata = (): BookMetadata => ({
    title: bookTitle, author: p.author, language: p.language, includeSceneTitles: p.scene_titles,
    subtitle: p.subtitle, contact: p.contact, sceneBreak: p.scene_break as SceneBreak, theme: p.theme as ExportTheme, pageSize: p.page_size as PageSize, tocScenes: p.toc_scenes,
    ...(matter ? { copyright: p.copyright, dedication: p.dedication, epigraph: p.epigraph, aboutAuthor: p.about_author, alsoBy: p.also_by } : {}),
    cover: format === 'epub' ? cover?.image ?? null : null,
  });
  const submit = async () => {
    setError(''); setBusy(true);
    try { const m = metadata(); validateBookMetadata(m); await onExport(format, m, p); onClose(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const pickCover = async (file: File) => {
    setError('');
    try { setCover({ name: file.name, image: coverImage(new Uint8Array(await file.arrayBuffer())) }); } catch (e) { setCover(null); setError(e instanceof Error ? e.message : 'That image could not be used.'); }
  };
  const area = (key: 'copyright' | 'dedication' | 'epigraph' | 'about_author' | 'also_by' | 'contact', label: string, rows: number, hint?: string) =>
    <label>{label}<textarea rows={rows} value={p[key]} placeholder={hint} onChange={e => set(key, e.target.value)} /></label>;

  return <div className="overlay">
    <section ref={card} tabIndex={-1} className="overlay-card export-dialog" role="dialog" aria-modal="true" aria-label="Export manuscript"
      onKeyDown={e => { if (e.key === 'Escape' && !busy) { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
      <header className="overlay-header"><h2>Export a reading copy</h2><button type="button" disabled={busy} onClick={onClose}>Cancel</button></header>
      <div className="export-scroll"><fieldset disabled={busy} className="export-options">
        <label>Format<select value={format} onChange={e => setFormat(e.target.value as BookFormat)}>{FORMATS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
        <p className="muted small">{FORMATS.find(f => f[0] === format)![2]}</p>
        <div className="export-grid">
          <label>Book title<input maxLength={500} value={bookTitle} onChange={e => setBookTitle(e.target.value)} /></label>
          <label>Subtitle (optional)<input maxLength={500} value={p.subtitle} onChange={e => set('subtitle', e.target.value)} /></label>
          <label>Author name (optional)<input maxLength={500} value={p.author} onChange={e => set('author', e.target.value)} /></label>
          <label>Language tag<input maxLength={35} value={p.language} onChange={e => set('language', e.target.value)} /></label>
        </div>

        {format === 'manuscript' && area('contact', 'Your contact details, for the title page', 4, 'Legal name\nAddress\nEmail · phone')}

        {matter && <details className="export-section">
          <summary>Front and back matter{[p.copyright, p.dedication, p.epigraph, p.about_author, p.also_by].some(x => x.trim()) ? ' (in use)' : ' (optional)'}</summary>
          <label>Copyright page
            <textarea rows={3} value={p.copyright} placeholder="One line per line of the notice" onChange={e => set('copyright', e.target.value)} /></label>
          {!p.copyright.trim() && <button type="button" className="link-button" onClick={() => set('copyright', `Copyright © ${new Date().getFullYear()} ${p.author.trim() || 'the author'}\nAll rights reserved.`)}>Fill in a standard notice</button>}
          {area('dedication', 'Dedication', 2)}
          {area('epigraph', 'Epigraph', 3, 'A quotation, then its source on a new paragraph')}
          {area('about_author', 'About the author', 4)}
          {area('also_by', 'Other books by you', 3, 'One title per line')}
        </details>}

        <details className="export-section" open={format !== 'docx'}>
          <summary>Layout</summary>
          <label className="check"><input type="checkbox" checked={p.scene_titles} onChange={e => set('scene_titles', e.target.checked)} />Include scene titles instead of scene separators</label>
          {format !== 'manuscript' && !p.scene_titles && <label>Between scenes<select value={p.scene_break} onChange={e => set('scene_break', e.target.value as Publication['scene_break'])}>{SCENE_BREAKS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>}
          {paged && <label>Look<select value={p.theme} onChange={e => set('theme', e.target.value as Publication['theme'])}>{EXPORT_THEMES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>}
          {format === 'print' && <label>Page size<select value={p.page_size} onChange={e => set('page_size', e.target.value as Publication['page_size'])}>{PAGE_SIZES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>}
          {format === 'epub' && p.scene_titles && <label className="check"><input type="checkbox" checked={p.toc_scenes} onChange={e => set('toc_scenes', e.target.checked)} />List scenes under each chapter in the contents</label>}
          {format === 'epub' && <div className="export-cover">
            <label className="attach file-pick">{cover ? 'Change the cover image…' : 'Add a cover image…'}<input type="file" accept="image/jpeg,image/png" aria-label="Cover image" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void pickCover(f); }} /></label>
            {cover ? <span>{cover.name} <button type="button" className="link-button" onClick={() => setCover(null)}>Remove</button></span> : <span className="muted small">JPEG or PNG. Stores usually ask for a tall image, about 1600 × 2560. Chosen each time; not kept in the book.</span>}
          </div>}
        </details>
      </fieldset></div>
      <p className="muted small">Reading copies contain your prose and what you enter here, and nothing else: no story records, notes, recovery drafts or keys. They use the last saved text. Your choices here are remembered with the book.</p>
      {error && <p className="error-text" role="alert">{error}</p>}
      <footer className="customize-footer"><span /><button type="button" className="primary" disabled={busy} onClick={() => void submit()}>{busy ? 'Preparing…' : 'Save reading copy'}</button></footer>
    </section>
  </div>;
}
