import type { EvidenceAnchor, ProjectState } from '../../domain/types';
import { sourceIsCurrent } from '../../domain/workspace';
export function SourceButtons({ sources, state, onOpen }: {
    sources: EvidenceAnchor[];
    state: ProjectState;
    onOpen: (a: EvidenceAnchor) => void;
}) {
    return <div className="source-buttons">{sources.map((a, i) => <button type="button" key={`${a.anchor_id}:${i}`} className="link-button" onClick={() => onOpen(a)} title={a.exact_quote}>
    {state.scenes.find(s => s.scene_id === a.scene_id)?.title ?? 'Removed source'} · r{a.scene_revision} · {sourceIsCurrent(a, state) ? 'current' : 'historical'}
  </button>)}</div>;
}
export function SceneSelect({ state, value, onChange, empty = 'Not linked' }: {
    state: ProjectState;
    value: string | null;
    onChange: (id: string | null) => void;
    empty?: string;
}) {
    return <select value={value ?? ''} onChange={e => onChange(e.target.value || null)}><option value="">{empty}</option>{state.chapters.filter(c => !c.deleted).sort((a, b) => a.order_index - b.order_index).map(c => <optgroup key={c.chapter_id} label={c.title}>{state.scenes.filter(s => s.chapter_id === c.chapter_id && !s.deleted).sort((a, b) => a.order_index - b.order_index).map(s => <option key={s.scene_id} value={s.scene_id}>{s.title}</option>)}</optgroup>)}</select>;
}
