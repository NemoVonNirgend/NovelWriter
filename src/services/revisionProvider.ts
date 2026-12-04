import type { ChatErrorCode } from './chatResponse';
import type { RevisionIntent } from '../domain/selectionRevision';
import { checkReplacement, MAX_SELECTION_CHARS } from '../domain/selectionRevision';
export interface RevisionInput { text: string; paragraphCount?: number; intent: RevisionIntent; instruction: string; signal: AbortSignal }
export type RevisionReply = { kind: 'options'; judgment?: string; alternatives: Array<{ label: string; text: string; note: string }> } |
  { kind: 'unavailable' | 'cancelled' | 'unchanged' | 'declined'; reason: string } |
  { kind: 'error'; code: ChatErrorCode; message: string; retryable: boolean; retryAfterMs?: number };
export interface RevisionProvider { label: string; isMock: boolean; suggest(input: RevisionInput): Promise<RevisionReply> }
export const REVISION_DEMO_TEXT = 'Elias studied his reflection in the dark window. His grey eyes looked almost silver in the rain.';
const SAMPLE_OPTIONS: Record<RevisionIntent, Array<{ label: string; text: string; note: string }>> = {
  clarify: [
    { label: 'Make the image direct', text: 'Elias studied his reflection in the dark window. In the rain, his grey eyes looked almost silver.', note: 'Moves the condition beside the visual detail. No new event or emotion is asserted.' },
    { label: 'Join the image', text: 'Elias studied his reflection in the dark window, his grey eyes almost silver in the rain.', note: 'Compresses the description into one sentence. The author decides whether the lighter pause suits the scene.' },
  ],
  tighten: [
    { label: 'Reduce the phrasing', text: 'Elias studied the dark window: his reflection, his grey eyes almost silver in the rain.', note: 'A more compressed, fragment-like rhythm. This is an option, not a correction.' },
    { label: 'Keep two beats', text: 'Elias studied his reflection. In the dark window, his grey eyes looked almost silver in the rain.', note: 'Separates the action from the image without adding plot information.' },
  ],
  mechanics: [],
  subtext: [
    { label: 'A withheld reaction', text: 'Elias studied his reflection in the dark window. His grey eyes looked almost silver in the rain. He kept looking.', note: 'Adds a lingering action that can suggest hesitation. This changes characterization and needs an author decision.' },
    { label: 'A distancing image', text: 'Elias studied his reflection in the dark window. In the rain, even his grey eyes looked unfamiliar, almost silver.', note: 'Adds estrangement from his own reflection. Use only if that feeling belongs here.' },
  ],
};
export function createFixtureRevisionProvider(): RevisionProvider {
  return { label: 'Offline sample alternatives (not live AI)', isMock: true,
    async suggest(input) {
      if (input.signal.aborted) return { kind: 'cancelled', reason: 'Request cancelled.' };
      if (input.text !== REVISION_DEMO_TEXT) return { kind: 'unavailable', reason: 'No scripted sample exists for this selection. Enter your own alternative below. Nothing was sent to a model.' };
      if (input.instruction.trim()) return { kind: 'unavailable', reason: 'The offline sample cannot interpret custom instructions. Enter your own alternative or clear the instruction to view the labeled samples.' };
      if (input.intent === 'mechanics') return { kind: 'unchanged', reason: 'The hand-authored sample has no mechanical correction to demonstrate.' };
      return { kind: 'options', alternatives: SAMPLE_OPTIONS[input.intent].map(x => ({ ...x })) };
    } };
}
/** A common proposal boundary for the native adapter or an injected fixture.
 * It receives only selected text and author instructions, not project authority. */
export async function requestRevisions(provider: RevisionProvider, input: RevisionInput): Promise<RevisionReply> {
  if (input.signal.aborted) return { kind: 'cancelled', reason: 'Request cancelled.' };
  if (!input.text.trim() || input.text.length > MAX_SELECTION_CHARS || input.instruction.length > 1000) throw new Error('Revision input exceeds its bounded scope.');
  if (!['clarify', 'tighten', 'subtext', 'mechanics'].includes(input.intent)) throw new Error('Unknown editorial intent.');
  const downstream = new AbortController();
  let rejectAbort: (error: Error) => void = () => {};
  const abort = new Promise<never>((_, reject) => { rejectAbort = reject; });
  const onAbort = () => { downstream.abort(); rejectAbort(new Error('cancelled')); };
  input.signal.addEventListener('abort', onAbort, { once: true });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    if (input.signal.aborted) return { kind: 'cancelled', reason: 'Request cancelled.' };
    const deadline = new Promise<never>((_, reject) => { timeout = setTimeout(() => { downstream.abort(); reject(new Error('Revision request timed out.')); }, 65_000); });
    const reply = await Promise.race([provider.suggest({ ...input, signal: downstream.signal }), abort, deadline]);
    if (input.signal.aborted) return { kind: 'cancelled', reason: 'Request cancelled.' };
    if (reply.kind !== 'options') return reply;
    if (reply.alternatives.length !== 2 || reply.alternatives.some(x => typeof x.text !== 'string' || checkReplacement(x.text) || typeof x.label !== 'string' || x.label.length > 120 || typeof x.note !== 'string' || x.note.length > 1000)) throw new Error('The revision provider returned invalid alternatives.');
    return reply;
  } catch (e) {
    if (input.signal.aborted) return { kind: 'cancelled', reason: 'Request cancelled.' };
    throw e;
  } finally { input.signal.removeEventListener('abort', onAbort); if (timeout) clearTimeout(timeout); void abort.catch(() => {}); }
}
