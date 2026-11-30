import pino, { type LoggerOptions } from 'pino';
import { configPino } from 'src/config/plugins/pino.config';
import type { RedisService } from 'src/infra/cache/redis.service';
import { ConversationRepository } from 'src/modules/conversation/state/conversation.repository';
import { describe, expect, it, vi } from 'vitest';
import { mockOf } from '../../../../support/testing/mock-of';

const PHONE = '5500000000000';

function productionPinoOptions(): LoggerOptions {
  const provider = (configPino.providers as { provide?: unknown; useValue?: unknown }[]).find(
    item => item.provide === 'pino-params',
  );
  const { redact, formatters, serializers } = (
    provider as { useValue: { pinoHttp: LoggerOptions } }
  ).useValue.pinoHttp;
  return { level: 'error', redact, formatters, serializers };
}

function redisReplyError(): Error {
  const error = new Error('OOM command not allowed when used memory > maxmemory');
  Object.assign(error, {
    command: { name: 'set', args: [`conversation:emergency:${PHONE}`, '1', 'EX', '600', 'NX'] },
  });
  return error;
}

function repositoryLoggingTo(lines: string[], failure: Error) {
  const logger = pino(productionPinoOptions(), { write: (line: string) => lines.push(line) });
  const adapter = {
    setContext: vi.fn(),
    error: (object: object, message: string) => logger.error(object, message),
  };
  const cache = mockOf<RedisService>()({
    setIfAbsent: vi.fn(async () => {
      throw failure;
    }),
    delete: vi.fn(async () => {
      throw failure;
    }),
  });
  return new ConversationRepository(cache, adapter as never);
}

describe('QE-001: erro do Redis no log da instrução de emergência', () => {
  it('QE-001 claimEmergencyNotice não leva o telefone completo ao log', async () => {
    const lines: string[] = [];
    const repository = repositoryLoggingTo(lines, redisReplyError());

    await repository.claimEmergencyNotice(PHONE);

    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(PHONE);
  });

  it('QE-001 releaseEmergencyNotice não leva o telefone completo ao log', async () => {
    const lines: string[] = [];
    const repository = repositoryLoggingTo(lines, redisReplyError());

    await repository.releaseEmergencyNotice(PHONE);

    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(PHONE);
  });

  it('QE-001 o serializer de erro descarta o command do ioredis', () => {
    const lines: string[] = [];
    const logger = pino(productionPinoOptions(), { write: (line: string) => lines.push(line) });

    logger.error({ err: redisReplyError() }, 'falha');

    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(PHONE);
    expect(lines[0]).toContain('OOM command not allowed');
  });
});

describe('QE-001: command aninhado no serializer de erro', () => {
  function logged(err: Error): string {
    const lines: string[] = [];
    const logger = pino(productionPinoOptions(), { write: (line: string) => lines.push(line) });
    logger.error({ err }, 'falha');
    expect(lines).toHaveLength(1);
    return lines[0] as string;
  }

  it('QE-001 AggregateError não leva o command dos erros internos ao log', () => {
    const line = logged(new AggregateError([redisReplyError()], 'varias falhas'));

    expect(line).not.toContain(PHONE);
    expect(line).toContain('OOM command not allowed');
  });

  it('QE-001 cause aninhado não leva o command ao log', () => {
    const line = logged(new Error('externo', { cause: redisReplyError() }));

    expect(line).not.toContain(PHONE);
    expect(line).toContain('OOM command not allowed');
  });

  it('QE-001 cause dentro de AggregateError não leva o command ao log', () => {
    const inner = new Error('meio', { cause: redisReplyError() });
    const line = logged(new AggregateError([inner], 'varias falhas'));

    expect(line).not.toContain(PHONE);
  });
});

describe('QE-001: telefone no texto de message e stack', () => {
  const textual = () => new Error(`ERR wrong key conversation:emergency:${PHONE} in use`);

  function logged(err: Error): string {
    const lines: string[] = [];
    const logger = pino(productionPinoOptions(), { write: (line: string) => lines.push(line) });
    logger.error({ err }, 'falha');
    return lines[0] as string;
  }

  it('QE-001 o serializer mascara o telefone em message e stack mantendo o resto', () => {
    const line = logged(textual());

    expect(line).not.toContain(PHONE);
    expect(line).toContain('ERR wrong key conversation:emergency:');
    expect(line).toContain('in use');
  });

  it('QE-001 o serializer mascara o telefone em message e stack de agregados e causas', () => {
    const aggregate = logged(new AggregateError([textual()], `agregado ${PHONE}`));
    const caused = logged(new Error(`externo ${PHONE}`, { cause: textual() }));

    expect(aggregate).not.toContain(PHONE);
    expect(caused).not.toContain(PHONE);
  });

  it('QE-001 claimEmergencyNotice não leva o telefone da message ao log', async () => {
    const lines: string[] = [];
    const repository = repositoryLoggingTo(lines, textual());

    await repository.claimEmergencyNotice(PHONE);

    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(PHONE);
    expect(lines[0]).toContain('ERR wrong key');
  });

  it('QE-001 releaseEmergencyNotice não leva o telefone da message ao log', async () => {
    const lines: string[] = [];
    const repository = repositoryLoggingTo(lines, textual());

    await repository.releaseEmergencyNotice(PHONE);

    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(PHONE);
  });
});
