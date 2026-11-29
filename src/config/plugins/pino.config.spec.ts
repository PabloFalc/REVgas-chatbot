import { Logger, PinoLogger } from 'nestjs-pino';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import {
  configPino,
  createLogger,
  REDACT_PATHS,
  redactUrl,
  pino as setupPino,
} from './pino.config';

describe('redactUrl', () => {
  it('esconde o verify token do webhook do WhatsApp', () => {
    expect(
      redactUrl('/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=segredo&hub.challenge=1'),
    ).toBe('/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=[REDACTED]&hub.challenge=1');
    expect(redactUrl('/x?hub.verify_token=segredo')).toBe('/x?hub.verify_token=[REDACTED]');
  });

  it('mantém as demais URLs', () => {
    expect(redactUrl('/health')).toBe('/health');
    expect(redactUrl(undefined)).toBe('');
  });
});

describe('REDACT_PATHS', () => {
  it('redige CPF no objeto e nos campos filhos em todos os ambientes', () => {
    const linhas: string[] = [];
    const logger = pino(
      { redact: { paths: REDACT_PATHS, censor: '[REDACTED]' } },
      { write: (linha: string) => linhas.push(linha) },
    );

    logger.info({ cpf: '11111111111', cliente: { cpf: '22222222222', nome: 'Ana' } });

    const registro = JSON.parse(linhas[0]);
    expect(registro.cpf).toBe('[REDACTED]');
    expect(registro.cliente.cpf).toBe('[REDACTED]');
    expect(registro.cliente.nome).toBe('Ana');
  });
});

describe('REDACT_PATHS (limites conhecidos)', () => {
  it.todo('redige cpf dentro de array e em mais de um nível de aninhamento');
});

describe('opções do pino-http', () => {
  type HttpOptions = {
    customLogLevel: (req: object, res: object, err?: Error) => string;
    customSuccessMessage: (req: object, res: object, ms: number) => string;
    customErrorMessage: (req: object, res: object, err: Error) => string;
    serializers: { req: (req: object) => object; res: (res: object) => object };
  };

  const options = (): HttpOptions => {
    const provider = (configPino.providers as { provide?: unknown; useValue?: unknown }[]).find(
      item => item.provide === 'pino-params',
    );
    return (provider as { useValue: { pinoHttp: HttpOptions } }).useValue.pinoHttp;
  };

  const req = (url: string) => ({ id: 'abc', method: 'GET', url });

  it('não loga /health e separa erro, aviso e info pelo status', () => {
    const { customLogLevel } = options();

    expect(customLogLevel(req('/health?x=1'), { statusCode: 200 })).toBe('silent');
    expect(customLogLevel(req('/x'), { statusCode: 200 })).toBe('info');
    expect(customLogLevel(req('/x'), { statusCode: 404 })).toBe('warn');
    expect(customLogLevel(req('/x'), { statusCode: 500 })).toBe('error');
    expect(customLogLevel(req('/x'), { statusCode: 200 }, new Error('x'))).toBe('error');
  });

  it('monta as mensagens de sucesso e de erro sem o verify token', () => {
    const { customSuccessMessage, customErrorMessage } = options();
    const url = '/webhooks/whatsapp?hub.verify_token=segredo';

    expect(customSuccessMessage(req(url), { statusCode: 200 }, 12.4)).toBe(
      '(abc) GET /webhooks/whatsapp?hub.verify_token=[REDACTED] 200 12ms',
    );
    expect(customErrorMessage(req(url), { statusCode: 500 }, new Error('falhou'))).toBe(
      '(abc) GET /webhooks/whatsapp?hub.verify_token=[REDACTED] 500 - falhou',
    );
    expect(
      customErrorMessage(req('/x'), { statusCode: 500 }, undefined as unknown as Error),
    ).toContain('500 - error');
  });

  it('serializa só id, método e url da requisição e o status da resposta', () => {
    const { serializers } = options();

    expect(serializers.req({ ...req('/x?hub.verify_token=a'), headers: { cookie: 'x' } })).toEqual({
      id: 'abc',
      method: 'GET',
      url: '/x?hub.verify_token=[REDACTED]',
    });
    expect(serializers.res({ statusCode: 201, getHeaders: () => ({}) })).toEqual({
      statusCode: 201,
    });
  });
});

describe('setup do logger', () => {
  it('pino usa o Logger do pino no app', () => {
    const logger = {};
    const app = { get: vi.fn(() => logger), useLogger: vi.fn() };

    setupPino(app as never);

    expect(app.get).toHaveBeenCalledWith(Logger);
    expect(app.useLogger).toHaveBeenCalledWith(logger);
  });

  it('createLogger devolve um PinoLogger', () => {
    expect(createLogger('Contexto')).toBeInstanceOf(PinoLogger);
  });
});
