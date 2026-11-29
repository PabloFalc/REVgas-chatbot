import { isTimeoutError } from '../../utils/guards';
import { parseJsonOrText } from '../../utils/parse-json';

export type HttpOutcome =
  | { kind: 'response'; ok: boolean; status: number; body: unknown }
  | { kind: 'failure'; timedOut: boolean };

export async function sendWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<HttpOutcome> {
  try {
    const response = await fetchFn(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    const body = parseJsonOrText(await response.text());
    return { kind: 'response', ok: response.ok, status: response.status, body };
  } catch (error) {
    return { kind: 'failure', timedOut: isTimeoutError(error) };
  }
}
