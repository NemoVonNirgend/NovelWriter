// Analysis provider boundary. Providers return contract-shaped results or a
// visible decline; they never receive tools, never write prose, and their
// output is untrusted data until validateAndEnrich accepts it.

import type { ExtractionResult } from '../domain/types';

export type ExtractionProposal = Pick<ExtractionResult, 'schema_version' | 'summary' | 'summary_evidence' | 'entities' | 'facts' | 'beats'>;
export type ProviderErrorCode = 'schema' | 'authentication' | 'configuration' | 'rate_limit' | 'transport' | 'timeout' | 'cancelled' | 'incomplete' | 'model_limits' | 'research';

export type ProviderReply =
  | { kind: 'result'; result: ExtractionProposal }
  | { kind: 'declined'; reason: string }
  | { kind: 'error'; code: ProviderErrorCode; message: string; retryable: boolean; retryAfterMs?: number };

export interface AnalysisProvider {
  readonly id: string;
  /** Visible label. Mock providers must say they are mocks. */
  readonly label: string;
  readonly isMock: boolean;
  readonly promptVersion?: string;
  readonly schemaVersion?: string;
  /** MP03/LP01: the request carries the selected scene's committed text,
   *  block ids, entity candidates, prompt/schema identity, and an
   *  AbortSignal; cooperative providers stop on abort, uncooperative ones are
   *  fenced by the queue before any write. Fixture providers may ignore the
   *  extra fields. */
  extractScene(input: {
    scene_id: string;
    scene_revision?: number;
    content_hash: string;
    text?: string;
    blocks?: Array<{ id: string; text: string }>;
    entities?: Array<{ entity_id: string; name: string; kind: string }>;
    prompt_version?: string;
    schema_version?: string;
    signal?: AbortSignal;
  }): Promise<ProviderReply>;
}
