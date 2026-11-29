import { ChatwootError } from 'src/core/erros/chatwoot/chatwoot.errors';

export function errorKind(error: unknown): string {
  if (error instanceof ChatwootError) return error.kind;
  return error instanceof Error ? error.name : 'unknown';
}

export function isGone(error: unknown): boolean {
  return error instanceof ChatwootError && error.kind === 'not_found';
}
