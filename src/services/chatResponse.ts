// Provider envelopes are untrusted. No raw error body is shown to authors or logs.
export interface ChatResponse { status: number; headers: Record<string, string>; text: string }
export type ChatErrorCode = 'schema' | 'authentication' | 'configuration' | 'rate_limit' | 'transport' | 'timeout' | 'cancelled' | 'incomplete' | 'model_limits' | 'research';
export type ChatParsed = { kind: 'proposal'; proposal: Record<string, unknown> } |
  { kind: 'declined'; reason: string } |
  { kind: 'error'; code: ChatErrorCode; message: string; retryable: boolean; retryAfterMs?: number };
export const isRecord = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
export function chatError(code: ChatErrorCode, message: string, retryable = false, retryAfterMs?: number): Extract<ChatParsed, {kind:'error'}> {
  return { kind: 'error', code, message, retryable, retryAfterMs };
}
/** A single Markdown wrapper is transport decoration, not a repair of JSON.
 * Arbitrary prose, partial objects and malformed JSON still fail validation. */
function jsonContent(text:string):unknown{
 const value=text.trim(),fence=/^```(?:json)?[ \t]*\r?\n([\s\S]*)\r?\n```$/i.exec(value);
 return JSON.parse(fence?fence[1]:value);
}
export function parseChatResponse(response: ChatResponse, maxChars = 200_000): ChatParsed {
  const { status, headers, text } = response;
  if (status === 429) {
    const raw = headers['retry-after']; const n = raw === undefined ? NaN : Number(raw);
    const ms = Number.isFinite(n) ? n * 1000 : raw ? Date.parse(raw) - Date.now() : NaN;
    return chatError('rate_limit', 'Provider rate limit. Try again after the indicated delay.', true,
      Number.isFinite(ms) ? Math.min(300_000, Math.max(0, ms)) : undefined);
  }
  if (status === 401 || status === 403) return chatError('authentication', 'The provider rejected the native credential or access.');
  if (status >= 500 || status === 408) return chatError('transport', 'The provider is temporarily unavailable.', true);
  if (status < 200 || status >= 300) return chatError('configuration', 'The provider rejected this model or request configuration.');
  if (text.length > maxChars) return chatError('schema', 'Provider output exceeded the size limit.');
  let outer: unknown;
  try { outer = JSON.parse(text); } catch { return chatError('schema', 'Provider output is not valid JSON.'); }
  if (!isRecord(outer)) return chatError('schema', 'Provider output must be a JSON object.');
  // Both real endpoint envelopes and explicit bare proposal fixtures are supported.
  if ('choices' in outer) {
    if (!Array.isArray(outer.choices) || outer.choices.length !== 1 || !isRecord(outer.choices[0]) || !isRecord(outer.choices[0].message)) return chatError('schema', 'Invalid Chat Completions envelope.');
    const choice = outer.choices[0]; const message = choice.message as Record<string, unknown>;
    if (typeof message.refusal === 'string' && message.refusal) return { kind: 'declined', reason: 'The provider declined this request. Your manuscript is unchanged.' };
    if (choice.finish_reason === 'length') return chatError('incomplete', 'The model reached its output token limit before finishing. Try another model or increase the provider output limit.');
    if (choice.finish_reason !== undefined && choice.finish_reason !== 'stop') return chatError('schema', 'Provider output was incomplete or used an unsupported response type.');
    if (typeof message.content !== 'string' || message.tool_calls != null) return chatError('schema', 'Provider returned unsupported content.');
    try { outer = jsonContent(message.content); } catch { return chatError('schema', 'Provider content is not valid JSON.'); }
  }
  if (!isRecord(outer)) return chatError('schema', 'The proposal must be an object.');
  if (typeof outer.refusal === 'string') return { kind: 'declined', reason: 'The provider declined this request. Your manuscript is unchanged.' };
  return { kind: 'proposal', proposal: outer };
}
/** Only allow our native error vocabulary through. Other thrown values may contain secrets. */
export function publicTransportError(value: unknown): Extract<ChatParsed, {kind:'error'}> {
  const code = isRecord(value) && typeof value.code === 'string' ? value.code : '';
  const codes: ChatErrorCode[] = ['schema','authentication','configuration','rate_limit','transport','timeout','cancelled','incomplete','model_limits','research'];
  if (!codes.includes(code as ChatErrorCode)) return chatError('transport', 'The native request failed.', true);
  const messages: Record<ChatErrorCode,string> = {
    schema:'The provider response was invalid or too large.', authentication:'The native credential is missing or was rejected.',
    configuration:'This connection or transmission permission is no longer valid. Configure it for the current project.',
    rate_limit:'The provider is busy. Try again later.', transport:'The native request failed.',
    timeout:'The AI request timed out. Try again or choose another model.', cancelled:'Request cancelled.',
    incomplete:'The provider connection ended before the reply was complete. Try again.',
    model_limits:'Could not retrieve this model’s supported output maximum. Refresh the model list or choose another model.',
    research:'Web search is unavailable or failed. Check the connected search service and try again.'
  };
  return chatError(code as ChatErrorCode, messages[code as ChatErrorCode], ['transport','timeout','rate_limit'].includes(code));
}
