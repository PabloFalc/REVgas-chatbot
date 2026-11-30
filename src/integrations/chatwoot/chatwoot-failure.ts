import { ChatwootError, mapChatwootError } from '../../core/errors/chatwoot/chatwoot.errors';

export type ChatwootFailureKind =
  | 'timeout'
  | 'network'
  | 'unauthorized'
  | 'not_found'
  | 'rejected'
  | 'server_error'
  | 'invalid_schema';

const STATUS_BY_KIND: Partial<Record<ChatwootFailureKind, number>> = {
  unauthorized: 401,
  not_found: 404,
  rejected: 422,
  server_error: 503,
};

export function failureFor(kind: ChatwootFailureKind, read: boolean): ChatwootError {
  switch (kind) {
    case 'timeout':
      return read
        ? new ChatwootError('unavailable', 'Chatwoot indisponível')
        : new ChatwootError(
            'unknown_outcome',
            'Chamada ao Chatwoot expirou; não se sabe se foi aplicada',
          );
    case 'network':
      return read
        ? new ChatwootError('unavailable', 'Chatwoot indisponível')
        : new ChatwootError(
            'unknown_outcome',
            'Falha de rede na chamada ao Chatwoot; não se sabe se foi aplicada',
          );
    case 'invalid_schema':
      return new ChatwootError('response', 'Resposta do Chatwoot fora do formato esperado', 200);
    default:
      return mapChatwootError(STATUS_BY_KIND[kind] as number);
  }
}
