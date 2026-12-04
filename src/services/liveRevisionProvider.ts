import { splitRevision } from '../domain/paragraphRevision';
import contract from '../../shared/provider-contract.json';
import { checkReplacement, MAX_SELECTION_CHARS } from '../domain/selectionRevision';
import { isRecord, parseChatResponse, publicTransportError } from './chatResponse';
import type { ChatResponse } from './chatResponse';
import type { RevisionInput, RevisionProvider, RevisionReply } from './revisionProvider';
export type RevisionExecutor = (input: RevisionInput) => Promise<ChatResponse>;
export function buildRevisionPrompt(input: Pick<RevisionInput,'text'|'intent'|'instruction'|'paragraphCount'>): string {
  return [...contract.revision_instructions, JSON.stringify({ selected_passage: input.text,
    paragraph_count: input.paragraphCount ?? 1, editorial_intent: input.intent, author_instruction: input.instruction })].join('\n');
}
/** Native transport is injected. This module never holds a key or performs fetch. */
export function createLiveRevisionProvider(model: string, execute: RevisionExecutor): RevisionProvider {
  return { label: `Requested revisions via ${model}`, isMock: false, async suggest(input): Promise<RevisionReply> {
    if (input.signal.aborted) return { kind: 'cancelled', reason: 'Request cancelled.' };
    if (!input.text.trim() || input.text.length > MAX_SELECTION_CHARS || input.instruction.length > 1000 ||
      !['clarify','tighten','subtext','mechanics'].includes(input.intent)) return { kind:'error', code:'configuration', message:'The selected passage or instruction exceeds its allowed scope.', retryable:false };
    try {
      const raw = await execute(input);
      if (input.signal.aborted) return { kind: 'cancelled', reason: 'Request cancelled.' };
      const parsed = parseChatResponse(raw, 64_000);
      if (parsed.kind !== 'proposal') return parsed;
      const p = parsed.proposal;
      const invalid = (): RevisionReply => ({kind:'error', code:'schema', message:'The provider returned invalid alternatives. Nothing was applied.', retryable:false});
      if (Object.keys(p).some(k => !['schema_version','judgment','alternatives'].includes(k)) ||
          p.schema_version !== contract.revision_schema_version || typeof p.judgment !== 'string' ||
          !p.judgment.trim() || p.judgment.length > 1000 || !Array.isArray(p.alternatives) || ![0,2].includes(p.alternatives.length)) return invalid();
      if (!p.alternatives.length) return {kind:'unchanged', reason:p.judgment};
      const alternatives: Array<{label:string;text:string;note:string}> = [];
      for (const x of p.alternatives) {
        if (!isRecord(x) || Object.keys(x).some(k => !['label','text','note'].includes(k)) ||
          typeof x.label !== 'string' || !x.label.trim() || x.label.length > 120 || typeof x.text !== 'string' || checkReplacement(x.text) ||
          typeof x.note !== 'string' || x.note.length > 1000) return invalid();
        try { splitRevision(x.text, input.paragraphCount ?? 1); } catch { return invalid(); }
        alternatives.push({label:x.label, text:x.text, note:x.note});
      }
      return {kind:'options', judgment:p.judgment, alternatives};
    } catch (e) { return input.signal.aborted ? {kind:'cancelled', reason:'Request cancelled.'} : publicTransportError(e); }
  } };
}
