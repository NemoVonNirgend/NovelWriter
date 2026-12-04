// Deterministic test/dev seam for the in-memory transport (SA00). Tests
// observe request barriers and hold acknowledgments at will — no sleep-based
// "is the save in flight" guesses, and faults can fire AFTER the first
// storage mutation, not only at request entry. Browser tests drive this
// through `window.__repoFaults` (installed by App in non-native mode only).

import { RepoError } from './repository';

export type SeamEvent =
  | { kind: 'request-start'; sceneId: string; revision: number }
  | { kind: 'commit'; sceneId: string; revision: number }
  | { kind: 'ack'; sceneId: string; revision: number }
  | { kind: 'failure'; sceneId: string; revision: number; reason: string };

export type SeamEventKind = SeamEvent['kind'];

export interface FaultSeam {
  /** Fail the next N save attempts. Stage selects WHERE the fault fires:
   *  - default: at request entry (nothing written yet);
   *  - `afterMutation`: after the first storage mutation but BEFORE commit
   *    (staging rolls the whole operation back — pre-commit failure);
   *  - `afterCommit`: after the staged state is published but BEFORE the
   *    acknowledgment returns (post-commit acknowledgment loss — the write
   *    stays committed; the caller still sees a storage error).
   *  `skip` lets a fault target a later barrier, e.g. the split TAIL write
   *  after the source write passes (skip: 1). */
  failNextSaves(count: number, opts?: { afterMutation?: boolean; afterCommit?: boolean; skip?: number }): void;
  setSaveDelay(ms: number): void;
  /** Hold every acknowledgment until released (deterministic in-flight). */
  holdAcks(): void;
  releaseAcks(): void;
  /** Barrier: resolve when the next event of this kind is recorded. The
   *  optional filter correlates by scene/revision so two concurrent
   *  operations cannot satisfy each other's waiter (MP00). */
  waitFor(kind: SeamEventKind, filter?: { sceneId?: string; revision?: number }): Promise<SeamEvent>;
  events(): SeamEvent[];
  reset(): void;
}

/** Internal surface used by the memory repository. */
export interface FaultSeamHandle extends FaultSeam {
  /** Called at request entry: records request-start, runs entry faults/delay. */
  enter(sceneId: string, revision: number): Promise<void>;
  /** Called after the first mutation of a staged save: runs post-mutation
   *  faults (pre-commit; the staged operation rolls back). */
  afterMutation(sceneId: string, revision: number): void;
  /** Called when the staged state is PUBLISHED: records the commit event. */
  commit(sceneId: string, revision: number): void;
  /** Called after publish, before the ack returns: runs acknowledgment-loss
   *  faults. The published state stays committed. */
  afterCommit(sceneId: string, revision: number): void;
  /** Called before the acknowledgment is returned: waits while held. */
  beforeAck(sceneId: string, revision: number): Promise<void>;
}

export function createFaultSeam(): FaultSeamHandle {
  let failCount = 0;
  let failAfterMutation = false;
  let failAfterCommit = false;
  let skip = 0;
  let delayMs = 0;
  let held = false;
  const releases: Array<() => void> = [];
  const log: SeamEvent[] = [];
  const waiters: Array<{ kind: SeamEventKind; matches?: (e: SeamEvent) => boolean; resolve: (e: SeamEvent) => void }> = [];

  let currentScene = '';
  let currentRevision = 0;

  const record = (event: SeamEvent) => {
    log.push(event);
    const ready = waiters.filter((w) => w.kind === event.kind && (w.matches ? w.matches(event) : true));
    for (const w of ready) w.resolve(event);
    for (const w of ready) waiters.splice(waiters.indexOf(w), 1);
  };

  const failNow = (stage: 'entry' | 'post-mutation' | 'post-commit') => {
    const stageMatches = stage === 'entry'
      ? !failAfterMutation && !failAfterCommit
      : stage === 'post-mutation' ? failAfterMutation : failAfterCommit;
    if (failCount > 0 && stageMatches) {
      if (skip > 0) { skip -= 1; return; } // let this barrier pass, fault the next
      failCount -= 1;
      const reason = stage === 'post-mutation'
        ? 'injected fault: storage failure after first mutation (staged operation rolled back)'
        : stage === 'post-commit'
          ? 'injected fault: acknowledgment lost after commit (staged state stays committed)'
          : 'injected fault: simulated storage failure';
      record({ kind: 'failure', sceneId: currentScene, revision: currentRevision, reason });
      throw new RepoError(reason, 'storage');
    }
  };

  return {
    failNextSaves(count: number, opts?: { afterMutation?: boolean; afterCommit?: boolean; skip?: number }) {
      failCount = count;
      failAfterMutation = opts?.afterMutation ?? false;
      failAfterCommit = opts?.afterCommit ?? false;
      skip = opts?.skip ?? 0;
    },
    setSaveDelay(ms: number) { delayMs = ms; },
    holdAcks() { held = true; },
    releaseAcks() {
      held = false;
      releases.forEach((fn) => fn());
      releases.length = 0;
    },
    waitFor(kind: SeamEventKind, filter?: { sceneId?: string; revision?: number }): Promise<SeamEvent> {
      // Correlation rule (SC00.3): wait ONLY for events recorded after this
      // call. Historical events (e.g. demo seeding saves) must never satisfy
      // a barrier meant for a new operation.
      const matches = filter
        ? (e: SeamEvent) =>
            (!filter.sceneId || e.sceneId === filter.sceneId)
            && (filter.revision === undefined || e.revision === filter.revision)
        : undefined;
      return new Promise((resolve) => waiters.push({ kind, matches, resolve }));
    },
    events: () => [...log],
    reset() {
      failCount = 0; failAfterMutation = false; failAfterCommit = false; skip = 0; delayMs = 0; held = false;
      releases.forEach((fn) => fn()); releases.length = 0; log.length = 0; waiters.length = 0;
    },
    async enter(sceneId: string, revision: number) {
      currentScene = sceneId; currentRevision = revision;
      record({ kind: 'request-start', sceneId, revision });
      failNow('entry');
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    },
    afterMutation(sceneId: string, revision: number) {
      currentScene = sceneId; currentRevision = revision;
      failNow('post-mutation');
    },
    commit(sceneId: string, revision: number) {
      currentScene = sceneId; currentRevision = revision;
      record({ kind: 'commit', sceneId, revision });
    },
    afterCommit(sceneId: string, revision: number) {
      currentScene = sceneId; currentRevision = revision;
      failNow('post-commit');
    },
    async beforeAck(sceneId: string, revision: number) {
      currentScene = sceneId; currentRevision = revision;
      if (held) await new Promise<void>((r) => releases.push(r));
      record({ kind: 'ack', sceneId, revision });
    },
  };
}
