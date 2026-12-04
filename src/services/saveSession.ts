import { createRecoveryJournal } from './recoveryJournal';
import type { Repository } from '../adapters/repository';
import type { JobSpec } from '../domain/types';

export type SaveState = 'clean' | 'pending' | 'saving' | 'error';

export interface EditorDocument {
  headJson: string;
  plainText: string;
}

export type FlushResult =
  | { ok: true; sceneId: string; revision: number; generation: number }
  | { ok: false; sceneId: string; reason: string };

const DEBOUNCE_MS = 800;

/** Structural (whitespace-normalized) JSON equality for no-op draft checks. */
function normalizedJson(text: string): string {
  try { return JSON.stringify(JSON.parse(text)); } catch { return text; }
}

export interface SceneSaveSession {
  readonly sceneId: string;
  /** Hook mount ownership. Safe across StrictMode setup/cleanup/setup. */
  activate(): void;
  dispose(): void;
  readonly state: SaveState;
  readonly lastError: string | null;
  readonly recoveryError: string | null;
  updateDraft(doc: EditorDocument): void;
  flush(): Promise<FlushResult>;
  /** Explicit discard of unsaved changes — separate from save failure. */
  discard(): void;
  retry(): Promise<FlushResult>;
  /** Latest known draft, or null when nothing new was authored. */
  currentDraft(): EditorDocument | null;
  /** Re-render subscription for the React binding. */
  subscribeForReact(fn: () => void): () => void;
}

export function createSceneSaveSession(options: {
  repo: Repository;
  sceneId: string;
  baselineRevision: number;
  jobSpec: () => JobSpec;
  onSaved: (revision: number) => void;
}): SceneSaveSession {
  const { repo, sceneId, jobSpec, onSaved } = options;
  let generation = 0;          // latest draft generation
  let acknowledged = 0;        // generation whose save was acknowledged
  let revision = options.baselineRevision;
  let latestDoc: EditorDocument | null = null;
  let dirty = false;
  let saveState: SaveState = 'clean';
  let lastError: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let failure: string | null = null; // sticky failure until retry/discard
  let waiters: Array<(r: FlushResult) => void> = [];
  let disposed = false;

  const listeners = new Set<() => void>();
  let lastNotifiedError: string | null = null;
  const emitState = () => {
    const next: SaveState = failure
      ? 'error'
      : running ? 'saving'
      : (dirty || acknowledged < generation) ? 'pending'
      : 'clean';
    const errorChanged = lastNotifiedError !== lastError;
    if (next !== saveState || errorChanged) {
      saveState = next;
      lastNotifiedError = lastError;
      listeners.forEach((l) => l());
    }
  };

  let recoveryError: string | null = null;
  const journal=createRecoveryJournal(repo,'scene',sceneId,message=>{recoveryError=message;listeners.forEach(l=>l());});

  const settle = (r: FlushResult) => {
    const w = waiters;
    waiters = [];
    w.forEach((fn) => fn(r));
  };

  const runSaveLoop = async (): Promise<FlushResult> => {
    if (running) {
      return new Promise((resolve) => waiters.push(resolve));
    }
    running = true;
    failure = null; // a new attempt clears the sticky error; success keeps it clear
    emitState();
    for (;;) {
      if (disposed) break; // retired sessions never start new writes
      const target = latestDoc;
      const targetGeneration = generation;
      if (!target || !dirty) break;
      dirty = false; // claimed; updateDraft during the await re-dirties
      emitState();
      try {
        const result = await repo.saveScene(sceneId, revision, target.headJson, target.plainText, jobSpec());
        revision = result.revision;
        journal.acknowledge(targetGeneration,revision);
        acknowledged = Math.max(acknowledged, targetGeneration);
        if (!disposed) onSaved(result.revision);
      } catch (error) {
        // Draft stays; nothing is dropped; the status never claims saved.
        dirty = true;
        running = false; // release the loop or retry()/flush() would hang forever
        const reason = error instanceof Error ? error.message : String(error);
        failure = reason;
        lastError = reason;
        emitState();
        settle({ ok: false, sceneId, reason });
        return { ok: false, sceneId, reason };
      }
      emitState();
      if (!dirty && acknowledged >= generation) break;
    }
    running = false;
    if (disposed) { const result: FlushResult = { ok: false, sceneId, reason: 'session disposed' }; settle(result); return result; }
    lastError = null; // recovered — including recovery through flush()
    emitState();
    const result: FlushResult = { ok: true, sceneId, revision, generation: acknowledged };
    settle(result);
    return result;
  };

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void runSaveLoop();
    }, DEBOUNCE_MS);
  };

  const retire = () => {
    disposed = true; journal.retire();
    if (timer) { clearTimeout(timer); timer = null; }
    settle({ ok: false, sceneId, reason: 'session disposed' });
  };
  const api: SceneSaveSession = {
    sceneId,
    activate() { disposed = false; journal.activate(); if (dirty && !running) schedule(); },
    dispose: retire,
    get state() { return saveState; },
    get lastError() { return lastError; },
    get recoveryError() { return recoveryError; },
    updateDraft(doc) {
      if (disposed) return;
      // MP01.A: phantom transactions (editable toggles, focus moves) re-emit
      // the UNCHANGED document; they are not authorship and must not clear a
      // sticky failure or schedule a phantom save. A real undo still counts:
      // its content differs from the current draft (B → A), so it passes.
      if (latestDoc && normalizedJson(latestDoc.headJson) === normalizedJson(doc.headJson)) {
        return;
      }
      // EVERY authored change (including undo/redo back to committed text)
      // advances the generation; callers filter initialization noise only.
      generation += 1;
      latestDoc = { headJson: doc.headJson, plainText: doc.plainText };
      dirty = true;
      journal.record(generation,revision,doc.headJson);
      failure = null;
      emitState();
      schedule();
    },
    flush() {
      if (disposed) return Promise.resolve({ ok: false, sceneId, reason: 'session disposed' });
      if (timer) { clearTimeout(timer); timer = null; }
      if (running) return runSaveLoop(); // chained onto the drain
      if (failure || dirty) return runSaveLoop();
      return Promise.resolve({ ok: true, sceneId, revision, generation: acknowledged });
    },
    discard() {
      if (timer) { clearTimeout(timer); timer = null; }
      dirty = false;
      failure = null;
      latestDoc = null;
      journal.acknowledge(generation,revision);
      // Journal sequence numbers must never rewind after an explicit discard.
      acknowledged = generation;
      emitState();
    },
    retry() {
      failure = null;
      if (latestDoc) dirty = true;
      return runSaveLoop();
    },
    currentDraft() {
      return latestDoc ? { ...latestDoc } : null;
    },
    subscribeForReact(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  (api as unknown as { __dispose: () => void }).__dispose = retire;
  return api;
}
