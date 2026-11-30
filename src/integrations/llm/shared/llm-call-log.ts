import type { LlmError } from '../../../core/errors/llm/llm.errors';
import type { LlmLogger } from '../llm.client';
import type { LlmUsage } from '../llm.schemas';

export type LlmCallDone = {
  content: string;
  model: string;
  usage: LlmUsage;
  status: number;
  durationMs: number;
};

export type LlmCallFailureContext = { status: number; durationMs: number; model: string };

export function logLlmFailure(
  logger: LlmLogger,
  operation: string,
  context: LlmCallFailureContext,
  error: LlmError,
): LlmError {
  logger.warn(
    {
      component: 'llm',
      operation,
      model: context.model,
      status: context.status,
      durationMs: context.durationMs,
      error: error.kind,
    },
    'llm request failed',
  );
  return error;
}

export function logLlmSuccess(logger: LlmLogger, operation: string, done: LlmCallDone): void {
  logger.info(
    {
      component: 'llm',
      operation,
      model: done.model,
      status: done.status,
      durationMs: done.durationMs,
      inputTokens: done.usage.inputTokens,
      outputTokens: done.usage.outputTokens,
    },
    'llm request',
  );
}
