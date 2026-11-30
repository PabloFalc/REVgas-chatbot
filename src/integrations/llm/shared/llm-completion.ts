import {
  type LlmError,
  LlmRejectedError,
  LlmResponseError,
} from '../../../core/errors/llm/llm.errors';
import type { ChatCompletion } from '../llm.schemas';

export type CompletionChoice = ChatCompletion['choices'][number];

export function readCompletionContent(choice: CompletionChoice, status: number): string | LlmError {
  if (choice.finish_reason === 'length') {
    return new LlmResponseError('Resposta da LLM cortada por limite de tokens', status);
  }
  if (choice.finish_reason === 'content_filter') {
    return new LlmRejectedError('Resposta da LLM bloqueada pelo filtro de conteúdo', status);
  }
  const content = choice.message.content;
  if (!content?.trim()) return new LlmResponseError('Resposta da LLM sem conteúdo', status);
  return content;
}
