import {
  LlmError,
  LlmResponseError,
  LlmUnavailableError,
  mapLlmError,
} from '../../core/errors/llm/llm.errors';
import type { LlmClient, LlmLogger } from './llm.client';
import {
  type ChatCompletion,
  chatCompletionSchema,
  type LlmObjectRequest,
  type LlmObjectResult,
  type LlmTextRequest,
  type LlmTextResult,
  type LlmUsage,
} from './llm.schemas';
import { type LlmCallDone, logLlmFailure, logLlmSuccess } from './shared/llm-call-log';
import { readCompletionContent } from './shared/llm-completion';
import { postJson } from './shared/llm-http';
import { parseLlmObject, toResponseJsonSchema } from './shared/llm-output';

export type OpenAiCompatibleOptions = {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  logger: LlmLogger;
  fetch?: typeof fetch;
  now?: () => number;
};

export class OpenAiCompatibleLlmClient implements LlmClient {
  private readonly url: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly logger: LlmLogger;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;

  constructor(options: OpenAiCompatibleOptions) {
    this.url = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.timeoutMs = options.timeoutMs;
    this.logger = options.logger;
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async generateText(request: LlmTextRequest): Promise<LlmTextResult> {
    const done = await this.complete(request, this.baseBody(request));
    logLlmSuccess(this.logger, request.operation, done);
    return {
      text: done.content,
      model: done.model,
      usage: done.usage,
      durationMs: done.durationMs,
    };
  }

  async generateObject<T>(request: LlmObjectRequest<T>): Promise<LlmObjectResult<T>> {
    let schema: Record<string, unknown>;
    try {
      schema = toResponseJsonSchema(request.schema);
    } catch (error) {
      this.logger.warn(
        { component: 'llm', operation: request.operation, model: this.model, error: 'rejected' },
        'llm request failed',
      );
      throw error;
    }
    const body = {
      ...this.baseBody(request),
      response_format: {
        type: 'json_schema',
        json_schema: { name: request.schemaName, schema, strict: true },
      },
    };
    const done = await this.complete(request, body);

    let object: T;
    try {
      object = parseLlmObject(done.content, request.schema);
    } catch (error) {
      if (error instanceof LlmError) {
        logLlmFailure(this.logger, request.operation, done, error);
      }
      throw error;
    }

    logLlmSuccess(this.logger, request.operation, done);
    return { object, model: done.model, usage: done.usage, durationMs: done.durationMs };
  }

  private baseBody(request: LlmTextRequest): Record<string, unknown> {
    return {
      model: this.model,
      messages: request.messages,
      ...(request.temperature !== undefined && { temperature: request.temperature }),
      ...(request.maxOutputTokens !== undefined && { max_tokens: request.maxOutputTokens }),
    };
  }

  private async complete(
    request: LlmTextRequest,
    body: Record<string, unknown>,
  ): Promise<LlmCallDone> {
    const startedAt = this.now();
    const outcome = await postJson({
      url: this.url,
      apiKey: this.apiKey,
      body,
      timeoutMs: request.timeoutMs ?? this.timeoutMs,
      fetch: this.fetchFn,
    });
    const durationMs = this.now() - startedAt;
    const { operation } = request;

    if (outcome.kind === 'failure') {
      const error = outcome.timedOut ? 'timeout' : 'network';
      this.logger.warn(
        { component: 'llm', operation, model: this.model, durationMs, error },
        'llm request failed',
      );
      throw new LlmUnavailableError(
        outcome.timedOut ? 'Chamada à LLM expirou' : 'Falha de rede na chamada à LLM',
      );
    }

    if (!outcome.ok) {
      const error = mapLlmError(outcome.status, outcome.body);
      this.logger.warn(
        {
          component: 'llm',
          operation,
          model: this.model,
          status: outcome.status,
          durationMs,
          error: error.kind,
        },
        'llm request failed',
      );
      throw error;
    }

    const envelope = chatCompletionSchema.safeParse(outcome.body);
    const partial = { status: outcome.status, durationMs };
    if (!envelope.success) {
      throw logLlmFailure(
        this.logger,
        operation,
        { ...partial, model: this.model },
        new LlmResponseError('Resposta da LLM fora do formato esperado', outcome.status),
      );
    }

    return this.interpret(operation, envelope.data, partial);
  }

  private interpret(
    operation: string,
    data: ChatCompletion,
    partial: { status: number; durationMs: number },
  ): LlmCallDone {
    const model = data.model ?? this.model;
    const usage: LlmUsage = {
      inputTokens: data.usage?.prompt_tokens,
      outputTokens: data.usage?.completion_tokens,
    };
    const [choice] = data.choices;
    const context = { ...partial, model, usage };
    const content = readCompletionContent(choice, partial.status);
    if (content instanceof LlmError) throw logLlmFailure(this.logger, operation, context, content);
    return { content, model, usage, ...partial };
  }
}
