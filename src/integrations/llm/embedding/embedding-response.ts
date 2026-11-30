import { LlmUnavailableError, mapLlmError } from '../../../core/errors/llm/llm.errors';
import type { HttpOutcome } from '../../shared/http-outcome';
import type { LlmLogger } from '../llm.client';

export type EmbeddingLogContext = { component: string; operation: string; model: string };

export type HttpResponse = Extract<HttpOutcome, { kind: 'response' }>;

export function acceptedResponse(
  outcome: HttpOutcome,
  logger: LlmLogger,
  context: EmbeddingLogContext,
  durationMs: number,
): HttpResponse {
  if (outcome.kind === 'failure') {
    const error = outcome.timedOut ? 'timeout' : 'network';
    logger.warn({ ...context, durationMs, error }, 'llm request failed');
    throw new LlmUnavailableError(
      outcome.timedOut ? 'Chamada de embedding expirou' : 'Falha de rede na chamada de embedding',
    );
  }

  if (!outcome.ok) {
    const error = mapLlmError(outcome.status, outcome.body);
    logger.warn(
      { ...context, status: outcome.status, durationMs, error: error.kind },
      'llm request failed',
    );
    throw error;
  }
  return outcome;
}
