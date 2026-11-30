import { LlmRejectedError, LlmResponseError } from 'src/core/errors/llm/llm.errors';
import { readCompletionContent } from 'src/integrations/llm/shared/llm-completion';
import { describe, expect, it } from 'vitest';

describe('readCompletionContent', () => {
  it('devolve o conteúdo quando a resposta terminou normalmente', () => {
    const choice = { message: { content: 'ok' }, finish_reason: 'stop' };
    expect(readCompletionContent(choice, 200)).toBe('ok');
  });

  it('recusa resposta cortada por limite de tokens', () => {
    const result = readCompletionContent(
      { message: { content: 'meio' }, finish_reason: 'length' },
      200,
    );
    expect(result).toBeInstanceOf(LlmResponseError);
  });

  it('recusa resposta bloqueada pelo filtro de conteúdo', () => {
    const choice = { message: { content: null }, finish_reason: 'content_filter' };
    expect(readCompletionContent(choice, 200)).toBeInstanceOf(LlmRejectedError);
  });

  it('recusa conteúdo vazio ou só com espaços', () => {
    expect(readCompletionContent({ message: { content: '  ' } }, 200)).toBeInstanceOf(
      LlmResponseError,
    );
    expect(readCompletionContent({ message: { content: null } }, 200)).toBeInstanceOf(
      LlmResponseError,
    );
  });
});
