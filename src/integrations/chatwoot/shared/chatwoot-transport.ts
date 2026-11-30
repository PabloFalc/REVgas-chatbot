import { ChatwootError } from '../../../core/errors/chatwoot/chatwoot.errors';

export type ChatwootMethod = 'GET' | 'POST';

export function buildRequestInit(
  method: ChatwootMethod,
  token: string,
  body?: Record<string, unknown>,
): RequestInit {
  return {
    method,
    headers: { api_access_token: token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  };
}

export function transportError(method: ChatwootMethod, timedOut: boolean): ChatwootError {
  if (method === 'GET') return new ChatwootError('unavailable', 'Chatwoot indisponível');
  return new ChatwootError(
    'unknown_outcome',
    timedOut
      ? 'Chamada ao Chatwoot expirou; não se sabe se foi aplicada'
      : 'Falha de rede na chamada ao Chatwoot; não se sabe se foi aplicada',
  );
}
