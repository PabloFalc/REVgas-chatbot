import type { PinoLogger } from 'nestjs-pino';
import { ChatwootError } from 'src/core/errors/chatwoot/chatwoot.errors';
import { maskPhone } from 'src/utils/personal-data/mask';

export function errorKind(error: unknown): string {
  if (error instanceof ChatwootError) return error.kind;
  return error instanceof Error ? error.name : 'unknown';
}

export function isGone(error: unknown): boolean {
  return error instanceof ChatwootError && error.kind === 'not_found';
}

export function isUnknownOutcome(error: unknown): boolean {
  return error instanceof ChatwootError && error.kind === 'unknown_outcome';
}

export function warnDesk(logger: PinoLogger, phone: string, error: unknown, message: string): void {
  logger.warn({ component: 'handoff', from: maskPhone(phone), error: errorKind(error) }, message);
}
