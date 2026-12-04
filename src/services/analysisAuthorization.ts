// Transmission permission is deliberately not persisted with a manuscript.
// A new open instance, configuration, or scope requires a new author decision.
import type { AnalysisJob } from '../domain/types';
export interface AnalysisAuthorization {
  projectEpoch: number;
  providerId: string;
  scope: { kind: 'project' } | { kind: 'scene'; sceneId: string; revision: number };
}
export function allowsAnalysis(grant: AnalysisAuthorization | null, epoch: number, providerId: string, job: Pick<AnalysisJob, 'scene_id' | 'input_revision' | 'provider_id'>): boolean {
  return !!grant && grant.projectEpoch === epoch && grant.providerId === providerId && job.provider_id === providerId &&
    (grant.scope.kind === 'project' || (grant.scope.sceneId === job.scene_id && grant.scope.revision === job.input_revision));
}
