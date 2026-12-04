/** The opening page's list of books in the author's book folder. The folder is
 *  the one the last book was created in or opened from (Documents on first
 *  launch). Listing is read-only and never opens a book. */
/** Read from the book itself for the most recent few; absent for the rest. */
export interface ShelfDetails { title: string; words: number; scenes: number; last_scene: string | null }
export interface ShelfBook { name: string; path: string; modified_ms: number; details?: ShelfDetails | null;revision_tag?:string;cover?:string|null }
export interface BookShelf { folder: string; books: ShelfBook[]; truncated: boolean;hidden_books?:ShelfBook[];trash_available?:boolean }
export type BookSort='recent'|'title'|'words';
export function libraryBooks(shelf:BookShelf|null|undefined,hiddenPaths:readonly string[]=[]){
  const hidden=new Set(hiddenPaths),all=[...new Map([...(shelf?.books??[]),...(shelf?.hidden_books??[])].map(book=>[book.path,book])).values()];
  return {visible:all.filter(book=>!hidden.has(book.path)),hidden:all.filter(book=>hidden.has(book.path))};
}
export function arrangeBooks(books:readonly ShelfBook[],query:string,sort:BookSort,series:Readonly<Record<string,string>>={}){
  const match=query.trim().toLocaleLowerCase(),filtered=books.filter(book=>[book.name,book.details?.title??'',series[book.path]??''].join(' ').toLocaleLowerCase().includes(match));
  return filtered.sort((a,b)=>sort==='title'?(a.details?.title??a.name).localeCompare(b.details?.title??b.name):sort==='words'?(b.details?.words??-1)-(a.details?.words??-1)||b.modified_ms-a.modified_ms:b.modified_ms-a.modified_ms||a.name.localeCompare(b.name));
}

/** Folder part of a file path, for either slash style. '' when there is none. */
export function folderOf(path: string): string {
  const at = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  if (at < 0) return '';
  // Keep a root such as "/" or "C:\" intact.
  return at === 0 || path[at - 1] === ':' ? path.slice(0, at + 1) : path.slice(0, at);
}

/** A suggested file inside the book folder, so dialogs start where the books are. */
export function inFolder(folder: string, fileName: string): string {
  if (!folder) return fileName;
  const separator = folder.includes('\\') && !folder.includes('/') ? '\\' : '/';
  return folder.endsWith('/') || folder.endsWith('\\') ? `${folder}${fileName}` : `${folder}${separator}${fileName}`;
}

/** Newest first; the native side already sorts, this keeps the page correct for any source. */
export function newestFirst(books: readonly ShelfBook[]): ShelfBook[] {
  return [...books].sort((a, b) => b.modified_ms - a.modified_ms || a.name.localeCompare(b.name));
}

/** "Today, 14:05", "Yesterday, 09:30", or a date for anything older. */
export function lastOpenedLabel(modifiedMs: number, now = Date.now(), locale?: string): string {
  if (!modifiedMs) return '';
  const when = new Date(modifiedMs), today = new Date(now);
  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((dayStart(today) - dayStart(when)) / 86_400_000);
  const time = when.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  return when.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** `YYYY-MM-DD HHMM` in the author's local time: the name of an automatic backup. */
export function backupStamp(when = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())} ${two(when.getHours())}${two(when.getMinutes())}`;
}
/** Remember the scene a book was last open on; the newest 50 books are kept. */
export function rememberScene(all: Readonly<Record<string, string>>, bookId: string, sceneId: string): Record<string, string> {
  const rest = Object.entries(all).filter(([id]) => id !== bookId).slice(-49);
  return Object.fromEntries([...rest, [bookId, sceneId]]);
}
