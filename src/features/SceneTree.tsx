// Chapter/scene structure panel. Order is metadata; identity is opaque IDs.
// All mutations go through repository operations that bump structure_revision.
//
// Every structural action is reachable three ways: by mouse (drag a row, or
// its "⋯" / right-click menu), by keyboard (F2 renames, Alt+↑/↓ moves, the
// menu button is in the tab order) and by touch (the menu button is always
// visible). Titles are edited in place; nothing opens a pop-up question.

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Chapter, Scene } from '../domain/types';
import { wordCount } from '../domain/editorProjection';

export interface SceneTreeProps {
  chapters: Chapter[];
  scenes: Scene[];
  /** SA02: disable structural controls while a transition is in flight. */
  disabled?: boolean;
  currentSceneId: string | null;
  /** The colour the author gave each scene in the outline, by scene id. */
  labels?: Readonly<Record<string, string>>;
  onSelectScene: (sceneId: string) => void;
  onAddChapter: (title: string) => void;
  onRenameChapter: (chapterId: string, title: string) => void;
  onDeleteChapter: (chapterId: string) => void;
  onMoveChapter: (chapterId: string, direction: -1 | 1) => void;
  /** New order of every live chapter, top to bottom. */
  onReorderChapters: (orderedIds: string[]) => void;
  onAddScene: (chapterId: string, title: string) => void;
  onRenameScene: (sceneId: string, title: string) => void;
  onDeleteScene: (sceneId: string) => void;
  onMoveScene: (sceneId: string, direction: -1 | 1) => void;
  /** Put a scene at `index` among the other scenes of `chapterId`. */
  onPlaceScene: (sceneId: string, chapterId: string, index: number) => void;
  onSplitScene: () => void;
  onMergeSceneUp: () => void;
  canSplitMerge: boolean;
}

type RowKind = 'chapter' | 'scene';
interface RowRef { kind: RowKind; id: string }
type Editing = (RowRef & { mode: 'rename' }) | { kind: 'chapter'; mode: 'new' } | { kind: 'scene'; mode: 'new'; chapterId: string };
interface DropHint extends RowRef { where: 'before' | 'after' | 'into' }

const Icon = ({ path, size = 14 }: { path: string; size?: number }) =>
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>;
const ICON = {
  open: 'M4 6l4 4 4-4', closed: 'M6 4l4 4-4 4',
  dots: 'M3.5 8h.01M8 8h.01M12.5 8h.01', plus: 'M8 3.5v9M3.5 8h9',
};

/** One-line title editor used for both renaming and creating. Enter saves,
 *  Escape cancels, leaving the box saves a changed, non-empty title. */
function TitleInput({ initial, label, onDone }: { initial: string; label: string; onDone: (title: string | null) => void }) {
  const input = useRef<HTMLInputElement | null>(null);
  const settled = useRef(false);
  useLayoutEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  const finish = (value: string | null) => { if (settled.current) return; settled.current = true; onDone(value); };
  const commit = () => { const title = (input.current?.value ?? '').trim(); finish(title && title !== initial ? title : null); };
  return <input ref={input} className="tree-input" type="text" aria-label={label} defaultValue={initial} maxLength={200}
    onKeyDown={e => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(null); }
    }}
    onBlur={commit} />;
}

interface MenuItem { label: string; onSelect: () => void; disabled?: boolean; danger?: boolean }

/** The row menu, shown at the pointer (right-click) or under the "⋯" button. */
function RowMenu({ x, y, label, items, onClose }: { x: number; y: number; label: string; items: Array<MenuItem | 'separator'>; onClose: () => void }) {
  const root = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState({ left: x, top: y });
  const buttons = () => [...(root.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
  useLayoutEffect(() => {
    // Keep the whole menu on screen.
    const box = root.current?.getBoundingClientRect();
    if (box) setPosition({ left: Math.max(4, Math.min(x, window.innerWidth - box.width - 4)), top: Math.max(4, Math.min(y, window.innerHeight - box.height - 4)) });
    buttons()[0]?.focus();
  }, [x, y]);
  useEffect(() => {
    const outside = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) onClose(); };
    document.addEventListener('mousedown', outside); window.addEventListener('blur', onClose);
    return () => { document.removeEventListener('mousedown', outside); window.removeEventListener('blur', onClose); };
  }, [onClose]);
  return <div ref={root} className="menu-popover context-menu" role="menu" aria-label={label} style={position}
    onKeyDown={e => {
      const all = buttons(); const at = all.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); onClose(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); all[(at + 1) % all.length]?.focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); all[(at - 1 + all.length) % all.length]?.focus(); }
    }}>
    {items.map((item, i) => item === 'separator'
      ? <div key={i} role="separator" className="menu-separator" />
      : <button key={i} type="button" role="menuitem" disabled={item.disabled} className={item.danger ? 'danger' : undefined} onClick={() => { onClose(); item.onSelect(); }}>{item.label}</button>)}
  </div>;
}

export function SceneTree(props: SceneTreeProps) {
  const { chapters, scenes, currentSceneId, disabled = false } = props;
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Editing | null>(null);
  const [menu, setMenu] = useState<(RowRef & { x: number; y: number; from: HTMLElement | null }) | null>(null);
  const [dragging, setDragging] = useState<RowRef | null>(null);
  const [drop, setDrop] = useState<DropHint | null>(null);

  const liveChapters = chapters.filter((c) => !c.deleted).sort((a, b) => a.order_index - b.order_index);
  const liveScenes = (chapterId: string) => scenes.filter((s) => s.chapter_id === chapterId && !s.deleted).sort((a, b) => a.order_index - b.order_index);
  const words = (list: Scene[]) => list.reduce((n, s) => n + wordCount(s.plain_text ?? ''), 0);

  // A structural change in flight cancels whatever was half-done here.
  useEffect(() => { if (disabled) { setEditing(null); setMenu(null); setDragging(null); setDrop(null); } }, [disabled]);

  const toggle = (chapterId: string) => setCollapsed((prev) => { const next = new Set(prev); if (next.has(chapterId)) next.delete(chapterId); else next.add(chapterId); return next; });
  const closeMenu = () => { const from = menu?.from; setMenu(null); from?.focus(); };
  const openMenu = (row: RowRef, at: { x: number; y: number }, from: HTMLElement | null) => { if (!disabled) setMenu({ ...row, ...at, from }); };
  const menuFromButton = (row: RowRef) => (e: React.MouseEvent<HTMLButtonElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    openMenu(row, { x: box.left, y: box.bottom + 2 }, e.currentTarget);
  };
  const menuFromPointer = (row: RowRef) => (e: React.MouseEvent) => { e.preventDefault(); openMenu(row, { x: e.clientX, y: e.clientY }, null); };

  /** Where a scene lands: `index` counts the destination chapter's visible scenes without the moved one. */
  const placeScene = (sceneId: string, chapterId: string, beforeSceneId: string | null) => {
    const others = liveScenes(chapterId).filter((s) => s.scene_id !== sceneId);
    const index = beforeSceneId === null ? others.length : others.findIndex((s) => s.scene_id === beforeSceneId);
    if (index < 0) return;
    // Dropping a scene where it already is changes nothing.
    if (liveScenes(chapterId).findIndex((s) => s.scene_id === sceneId) === index) return;
    props.onPlaceScene(sceneId, chapterId, index);
  };
  const placeChapter = (chapterId: string, targetId: string, where: 'before' | 'after') => {
    if (chapterId === targetId) return;
    const order = liveChapters.map((c) => c.chapter_id).filter((id) => id !== chapterId);
    order.splice(order.indexOf(targetId) + (where === 'after' ? 1 : 0), 0, chapterId);
    if (order.join('|') !== liveChapters.map((c) => c.chapter_id).join('|')) props.onReorderChapters(order);
  };

  const dragProps = (row: RowRef) => ({
    draggable: !disabled && editing === null,
    onDragStart: (e: React.DragEvent) => { e.stopPropagation(); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', row.id); setDragging(row); },
    onDragEnd: () => { setDragging(null); setDrop(null); },
  });
  /** Upper half of a row means "before it", lower half "after it". */
  const half = (e: React.DragEvent): 'before' | 'after' => { const box = e.currentTarget.getBoundingClientRect(); return e.clientY < box.top + box.height / 2 ? 'before' : 'after'; };
  const dropOnScene = (scene: Scene, siblings: Scene[]) => ({
    onDragOver: (e: React.DragEvent) => {
      if (dragging?.kind !== 'scene' || dragging.id === scene.scene_id) return;
      e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move';
      const where = half(e); if (drop?.id !== scene.scene_id || drop.where !== where) setDrop({ kind: 'scene', id: scene.scene_id, where });
    },
    onDrop: (e: React.DragEvent) => {
      if (dragging?.kind !== 'scene') return;
      e.preventDefault(); e.stopPropagation();
      const where = half(e), at = siblings.findIndex((s) => s.scene_id === scene.scene_id);
      const next = siblings.slice(at + 1).find((s) => s.scene_id !== dragging.id);
      placeScene(dragging.id, scene.chapter_id, where === 'before' ? scene.scene_id : next?.scene_id ?? null);
      setDragging(null); setDrop(null);
    },
  });
  const dropOnChapter = (chapter: Chapter) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!dragging || (dragging.kind === 'chapter' && dragging.id === chapter.chapter_id)) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'move';
      const where = dragging.kind === 'scene' ? 'into' : half(e);
      if (drop?.id !== chapter.chapter_id || drop.where !== where) setDrop({ kind: 'chapter', id: chapter.chapter_id, where });
    },
    onDrop: (e: React.DragEvent) => {
      if (!dragging) return;
      e.preventDefault();
      if (dragging.kind === 'scene') placeScene(dragging.id, chapter.chapter_id, null);
      else placeChapter(dragging.id, chapter.chapter_id, half(e));
      setDragging(null); setDrop(null);
    },
  });
  const dropClass = (row: RowRef) => drop && drop.kind === row.kind && drop.id === row.id ? ` drop-${drop.where}` : '';

  /** F2 renames, Alt+↑/↓ moves, the context-menu key opens the menu. */
  const rowKeys = (row: RowRef) => (e: React.KeyboardEvent<HTMLElement>) => {
    if (disabled || editing) return;
    if (e.key === 'F2') { e.preventDefault(); setEditing({ ...row, mode: 'rename' }); }
    else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const direction = e.key === 'ArrowUp' ? -1 : 1;
      if (row.kind === 'scene') props.onMoveScene(row.id, direction); else props.onMoveChapter(row.id, direction);
    } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault(); const box = e.currentTarget.getBoundingClientRect(); openMenu(row, { x: box.left + 16, y: box.bottom }, e.currentTarget);
    }
  };

  const menuItems = (): Array<MenuItem | 'separator'> => {
    if (!menu) return [];
    if (menu.kind === 'chapter') {
      const index = liveChapters.findIndex((c) => c.chapter_id === menu.id);
      return [
        { label: 'Rename', onSelect: () => setEditing({ kind: 'chapter', id: menu.id, mode: 'rename' }) },
        { label: 'New scene', onSelect: () => { setCollapsed((prev) => { const next = new Set(prev); next.delete(menu.id); return next; }); setEditing({ kind: 'scene', mode: 'new', chapterId: menu.id }); } },
        'separator',
        { label: 'Move up', disabled: index <= 0, onSelect: () => props.onMoveChapter(menu.id, -1) },
        { label: 'Move down', disabled: index === liveChapters.length - 1, onSelect: () => props.onMoveChapter(menu.id, 1) },
        'separator',
        { label: 'Delete chapter…', danger: true, onSelect: () => props.onDeleteChapter(menu.id) },
      ];
    }
    const scene = scenes.find((s) => s.scene_id === menu.id);
    const chapterIndex = liveChapters.findIndex((c) => c.chapter_id === scene?.chapter_id);
    const siblings = scene ? liveScenes(scene.chapter_id) : [];
    const at = siblings.findIndex((s) => s.scene_id === menu.id);
    const first = at === 0, last = at === siblings.length - 1;
    return [
      { label: 'Rename', onSelect: () => setEditing({ kind: 'scene', id: menu.id, mode: 'rename' }) },
      'separator',
      { label: first ? 'Move to previous chapter' : 'Move up', disabled: first && chapterIndex <= 0, onSelect: () => props.onMoveScene(menu.id, -1) },
      { label: last ? 'Move to next chapter' : 'Move down', disabled: last && chapterIndex === liveChapters.length - 1, onSelect: () => props.onMoveScene(menu.id, 1) },
      'separator',
      { label: 'Delete scene…', danger: true, onSelect: () => props.onDeleteScene(menu.id) },
    ];
  };

  const allLive = scenes.filter((s) => !s.deleted);
  return (
    <nav className={`scene-tree${dragging ? ' is-dragging' : ''}`} aria-label="Manuscript structure">
      <div className="tree-actions">
        <button type="button" className="quiet" disabled={disabled} onClick={() => setEditing({ kind: 'chapter', mode: 'new' })}>+ New chapter</button>
        {props.canSplitMerge && <>
          <button type="button" className="quiet" disabled={disabled} onClick={props.onSplitScene} title="Everything after the cursor becomes a new scene">Split scene here</button>
          <button type="button" className="quiet" disabled={disabled} onClick={props.onMergeSceneUp} title="Join this scene onto the end of the one before it">Join with previous</button>
        </>}
      </div>
      <ul>
        {liveChapters.map((chapter) => {
          const chapterScenes = liveScenes(chapter.chapter_id);
          const isCollapsed = collapsed.has(chapter.chapter_id);
          const row: RowRef = { kind: 'chapter', id: chapter.chapter_id };
          const renaming = editing?.mode === 'rename' && editing.kind === 'chapter' && editing.id === chapter.chapter_id;
          return (
            <li key={chapter.chapter_id}>
              <div className={`chapter-row${dropClass(row)}`} {...dragProps(row)} {...dropOnChapter(chapter)} onContextMenu={menuFromPointer(row)}>
                <button type="button" className="collapse" aria-expanded={!isCollapsed} aria-label={`${isCollapsed ? 'Show' : 'Hide'} scenes in ${chapter.title}`} onClick={() => toggle(chapter.chapter_id)}>
                  <Icon path={isCollapsed ? ICON.closed : ICON.open} />
                </button>
                {renaming
                  ? <TitleInput initial={chapter.title} label={`Rename chapter ${chapter.title}`} onDone={(title) => { setEditing(null); if (title) props.onRenameChapter(chapter.chapter_id, title); }} />
                  : <span className="chapter-title" tabIndex={0} title="Double-click or press F2 to rename" onDoubleClick={() => !disabled && setEditing({ ...row, mode: 'rename' })} onKeyDown={rowKeys(row)}>{chapter.title}</span>}
                <span className="row-count" title="Saved words in this chapter">{words(chapterScenes).toLocaleString()}</span>
                <button type="button" className="row-menu" aria-haspopup="menu" aria-label={`Actions for chapter ${chapter.title}`} disabled={disabled} onClick={menuFromButton(row)}><Icon path={ICON.dots} /></button>
              </div>
              {!isCollapsed && (
                <ul className="scene-list">
                  {chapterScenes.map((scene) => {
                    const sceneRow: RowRef = { kind: 'scene', id: scene.scene_id };
                    const renamingScene = editing?.mode === 'rename' && editing.kind === 'scene' && editing.id === scene.scene_id;
                    return (
                      <li key={scene.scene_id} className={`${scene.scene_id === currentSceneId ? 'selected' : ''}${dropClass(sceneRow)}`}
                        {...dragProps(sceneRow)} {...dropOnScene(scene, chapterScenes)} onContextMenu={menuFromPointer(sceneRow)}>
                        {renamingScene
                          ? <TitleInput initial={scene.title} label={`Rename scene ${scene.title}`} onDone={(title) => { setEditing(null); if (title) props.onRenameScene(scene.scene_id, title); }} />
                          : <button type="button" className="scene-button" title="Double-click or press F2 to rename" onClick={() => props.onSelectScene(scene.scene_id)}
                              onDoubleClick={() => !disabled && setEditing({ ...sceneRow, mode: 'rename' })} onKeyDown={rowKeys(sceneRow)}>{props.labels?.[scene.scene_id] && <span className={`scene-label-dot label-${props.labels[scene.scene_id]}`} aria-hidden="true" />}{scene.title}</button>}
                        <span className="row-count" title="Saved words in this scene">{wordCount(scene.plain_text ?? '').toLocaleString()}</span>
                        <button type="button" className="row-menu" aria-haspopup="menu" aria-label={`Actions for scene ${scene.title}`} disabled={disabled} onClick={menuFromButton(sceneRow)}><Icon path={ICON.dots} /></button>
                      </li>
                    );
                  })}
                  <li className="new-row">
                    {editing?.mode === 'new' && editing.kind === 'scene' && editing.chapterId === chapter.chapter_id
                      ? <TitleInput initial="" label={`Title of the new scene in ${chapter.title}`} onDone={(title) => { setEditing(null); if (title) props.onAddScene(chapter.chapter_id, title); }} />
                      : <button type="button" className="add-scene" disabled={disabled} aria-label={`New scene in ${chapter.title}`} onClick={() => setEditing({ kind: 'scene', mode: 'new', chapterId: chapter.chapter_id })}><Icon path={ICON.plus} size={11} /> Scene</button>}
                  </li>
                </ul>
              )}
            </li>
          );
        })}
        {editing?.mode === 'new' && editing.kind === 'chapter' && <li className="new-row new-chapter">
          <TitleInput initial="" label="Title of the new chapter" onDone={(title) => { setEditing(null); if (title) props.onAddChapter(title); }} />
        </li>}
      </ul>
      <p className="tree-total" data-testid="tree-total">{words(allLive).toLocaleString()} saved words in {liveChapters.length} chapter{liveChapters.length === 1 ? '' : 's'}</p>
      {menu && <RowMenu x={menu.x} y={menu.y} label={menu.kind === 'chapter' ? 'Chapter actions' : 'Scene actions'} items={menuItems()} onClose={closeMenu} />}
    </nav>
  );
}
