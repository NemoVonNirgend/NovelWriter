// Scene save coordinator (C01). Owns one scene's draft-to-storage pipeline for
// a project session. Invariants:
// - every draft update gets a monotonic generation;
// - a save captures an immutable document + its generation;
// - "clean" is only ever reported when the LATEST generation is acknowledged;
// - an in-flight save never swallows newer edits: after an acknowledgment, any
//   newer dirty generation is persisted next;
// - flush() drains to a typed success/failure and never discards a draft;
// - disposal is explicit and is not a save.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Repository } from '../adapters/repository';
import type { JobSpec } from '../domain/types';

import { createSceneSaveSession } from './saveSession';
import type { SceneSaveSession } from './saveSession';
export { createSceneSaveSession } from './saveSession';
export type { SaveState, EditorDocument, FlushResult, SceneSaveSession } from './saveSession';

/** React binding: one session per (project session, sceneId + epoch). The
 *  epoch lets callers invalidate a session after restore/import operations
 *  that change the scene's baseline outside the coordinator. */
export function useSceneSaveSession(options: {
  repo: Repository;
  sceneId: string | null;
  sessionEpoch: number;
  baselineRevision: number;
  jobSpec: () => JobSpec;
  onSaved: (revision: number) => void;
}) {
  const { repo, sceneId, sessionEpoch, baselineRevision, jobSpec, onSaved } = options;
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const jobSpecRef = useRef(jobSpec);
  jobSpecRef.current = jobSpec;

  const session = useMemo(() => {
    void sessionEpoch; void baselineRevision; // identity keys only; see deps
    if (!sceneId) return null;
    return createSceneSaveSession({
      repo: repo.forSession(),
      sceneId,
      baselineRevision,
      jobSpec: () => jobSpecRef.current(),
      onSaved: (rev) => onSavedRef.current(rev),
    });
    // Deliberate: session identity is exactly (repo, sceneId, epoch). A new
    // scene or an epoch bump (restore/import/open) creates a fresh session so
    // drafts and baselines never leak across boundaries.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, sceneId, sessionEpoch]) as SceneSaveSession | null;

  useEffect(() => {
    session?.activate();
    return () => { session?.dispose(); };
  }, [session]);

  const [, force] = useState(0);
  useEffect(() => {
    if (!session) return;
    return session.subscribeForReact(() => force((n) => n + 1));
  }, [session]);

  // Best-effort drain on tab unload. The durability path for the desktop app
  // is the native close-request protocol in App, not this handler. Crash
  // recovery beyond committed snapshots is a documented remaining limitation.
  useEffect(() => {
    const handler = () => { void session?.flush(); };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [session]);

  const emergencyExport = useCallback((): string => {
    const doc = session?.currentDraft();
    const text = doc?.plainText ?? '';
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `emergency-${sceneId ?? 'scene'}-${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    return text;
  }, [session, sceneId]);

  return { session, emergencyExport };
}
