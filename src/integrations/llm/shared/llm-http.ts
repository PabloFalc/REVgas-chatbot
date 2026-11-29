import { type HttpOutcome, sendWithTimeout } from '../../shared/http-outcome';

export type PostJsonParams = {
  url: string;
  apiKey: string;
  body: unknown;
  timeoutMs: number;
  fetch: typeof fetch;
};

export function postJson(params: PostJsonParams): Promise<HttpOutcome> {
  return sendWithTimeout(
    params.fetch,
    params.url,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(params.body),
    },
    params.timeoutMs,
  );
}
