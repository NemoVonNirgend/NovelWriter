// Native close-request lifecycle (SC01.D + MP01.A), extracted from App so the
// exact guard behavior is unit-testable against a fake Tauri window emitter.
//
// Contract:
// - exactly ONE listener is mounted while installed (rerenders/StrictMode
//   re-install symmetrically); none after cleanup;
// - a registration promise that resolves AFTER cleanup releases its unlisten
//   immediately; registration REJECTION is surfaced, never swallowed;
// - every close event is prevented FIRST — the window never closes itself out
//   from under an unresolved save, including duplicate/reentrant events;
// - the protocol runs serialized with all other transitions and reads the
//   CURRENT session (via the host's closures, not a stale capture);
// - a close-in-progress LATCH is set inside the serialized runner (after the
//   flush succeeds, before destroy) and rechecked there, so a second event
//   racing the first cannot start a competing destroy;
// - a failed flush blocks closing (banner), does NOT latch — a later close
//   retries the whole protocol;
// - destroy() only ever runs AFTER a successful flush, exactly once per
//   successful protocol; a destroy failure RESETS the latch so the author can
//   try again; flush and destroy rejections are surfaced visibly.

export interface CloseRequestedEvent {
  preventDefault(): void;
}

export interface CloseGuardWindow {
  onCloseRequested(handler: (event: CloseRequestedEvent) => void | Promise<void>): Promise<() => void>;
  destroy(): Promise<void>;
}

export interface CloseGuardHost {
  /** Serialized transition runner (the stable queueTransition). */
  runSerialized<T>(fn: () => Promise<T>): Promise<T>;
  /** Flush the CURRENT session's draft; null session counts as clean. */
  flush(): Promise<FlushCheck>;
  onBlocked(reason: string): void;
  onCloseFailed(error: string): void;
  onRegistrationFailed(error: string): void;
}

export type FlushCheck = { ok: true } | { ok: false; reason: string };

export function installCloseGuard(win: CloseGuardWindow, host: CloseGuardHost): () => void {
  let unlisten: (() => void) | null = null;
  let cancelled = false;
  // MP01.A reentrancy latch: true only between the successful flush and the
  // completed destroy of ONE close protocol.
  let closing = false;
  void win.onCloseRequested(async (event) => {
    event.preventDefault(); // EVERY event is prevented, duplicates included
    if (closing) return;
    try { await host.runSerialized(async () => {
      if (closing) return; // recheck inside the serialized runner
      const result = await host.flush();
      if (result.ok === false) {
        // Not latched: a deliberate later close retries the protocol.
        host.onBlocked(result.reason);
        return;
      }
      closing = true;
      try {
        await win.destroy();
      } catch (e) {
        closing = false; // re-arm: a later close attempt retries
        host.onCloseFailed(e instanceof Error ? e.message : String(e));
      }
    }); } catch (e) {
      closing = false;
      host.onCloseFailed(e instanceof Error ? e.message : String(e));
    }
  }).then((fn) => {
    if (cancelled) fn(); // registration resolved after cleanup: release now
    else unlisten = fn;
  }, (e) => {
    // Registration itself failed: no guard is installed; surface it.
    host.onRegistrationFailed(e instanceof Error ? e.message : String(e));
  });
  return () => {
    cancelled = true;
    unlisten?.();
  };
}
