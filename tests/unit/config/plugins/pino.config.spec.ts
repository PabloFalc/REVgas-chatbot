import { Logger, PinoLogger } from 'nestjs-pino';
import pino, { type LoggerOptions } from 'pino';
import {
  PII_MAX_DEPTH,
  REDACT_PATHS,
  redactCensor,
  redactPii,
  redactUrl,
} from 'src/config/plugins/log-redaction';
import { configPino, createLogger, pino as setupPino } from 'src/config/plugins/pino.config';
import { describe, expect, it, vi } from 'vitest';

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

  function registrar(objeto: object) {
    const linhas: string[] = [];
    const logger = pino(
      { redact: { paths: REDACT_PATHS, censor: redactCensor } },
      { write: (linha: string) => linhas.push(linha) },
    );
    logger.info(objeto);
    return JSON.parse(linhas[0]);
  }

  it('mascara phone e from no objeto e nos campos filhos em todos os ambientes', () => {
    const registro = registrar({
      phone: '5586999990000',
      from: '5586999991111',
      cliente: { phone: '5586999992222', from: '5586999993333' },
    });

    expect(registro.phone).toBe('*******0000');
    expect(registro.from).toBe('*******1111');
    expect(registro.cliente.phone).toBe('*******2222');
    expect(registro.cliente.from).toBe('*******3333');
  });

  it('mantém igual o telefone já mascarado', () => {
    const registro = registrar({ phone: '*******0000', from: '*******1111' });

    expect(registro.phone).toBe('*******0000');
    expect(registro.from).toBe('*******1111');
  });

  it('redige address e street', () => {
    const registro = registrar({
      address: { street: 'Rua das Flores', number: '120' },
      cliente: { address: 'Rua das Flores 120', street: 'Rua das Flores' },
      street: 'Rua das Flores',
    });

    expect(registro.address).toBe('[REDACTED]');
    expect(registro.cliente.address).toBe('[REDACTED]');
    expect(registro.cliente.street).toBe('[REDACTED]');
    expect(registro.street).toBe('[REDACTED]');
  });

  it('redige email em todos os ambientes e mascara to', () => {
    const registro = registrar({ email: 'ana@exemplo.com', to: '5586999990000' });

    expect(registro.email).toBe('[REDACTED]');
    expect(registro.to).toBe('*******0000');
  });

  it('não redige name de erro', () => {
    const registro = registrar({ error: { name: 'TimeoutError' }, name: 'DrizzleError' });

    expect(registro.error.name).toBe('TimeoutError');
    expect(registro.name).toBe('DrizzleError');
  });
});

describe('redação de PII em qualquer nível', () => {
  type LogOptions = Pick<LoggerOptions, 'redact' | 'formatters'>;

  const opcoesDoLog = (): LogOptions => {
    const provider = (configPino.providers as { provide?: unknown; useValue?: unknown }[]).find(
      item => item.provide === 'pino-params',
    );
    const { redact, formatters } = (provider as { useValue: { pinoHttp: LogOptions } }).useValue
      .pinoHttp;
    return { redact, formatters };
  };

  function registrar(objeto: object) {
    const linhas: string[] = [];
    const logger = pino(opcoesDoLog(), { write: (linha: string) => linhas.push(linha) });
    logger.info(objeto);
    return JSON.parse(linhas[0]);
  }

  it('redige cpf dentro de array', () => {
    const registro = registrar({ lista: [{ cpf: '11111111111', nome: 'Ana' }, { cpf: 222 }] });

    expect(registro.lista).toEqual([{ cpf: '[REDACTED]', nome: 'Ana' }, { cpf: '[REDACTED]' }]);
  });

  it('redige cpf em mais de um nível de aninhamento', () => {
    const registro = registrar({ a: { b: { cpf: '11111111111', c: { d: { cpf: '2' } } } } });

    expect(registro.a.b.cpf).toBe('[REDACTED]');
    expect(registro.a.b.c.d.cpf).toBe('[REDACTED]');
  });

  it('redige email aninhado e dentro de array', () => {
    const registro = registrar({
      a: { b: { email: 'ana@exemplo.com' } },
      lista: [{ email: 'bia@exemplo.com' }],
    });

    expect(registro.a.b.email).toBe('[REDACTED]');
    expect(registro.lista[0].email).toBe('[REDACTED]');
  });

  it('mascara as chaves de telefone aninhadas e dentro de array', () => {
    const registro = registrar({
      a: {
        b: {
          phone: '5586999990000',
          from: '5586999991111',
          to: 5586999992222,
          phoneNumber: '+5586999993333',
          phone_number: '5586999994444',
          wa_id: '5586999995555',
          recipient: '5586999996666',
          recipient_id: '5586999997777',
        },
      },
      contatos: [{ wa_id: '5586999998888' }],
      cliente: { phones: ['5586900000001', '5586900000002'] },
    });

    expect(registro.a.b).toEqual({
      phone: '*******0000',
      from: '*******1111',
      to: '*******2222',
      phoneNumber: '*******3333',
      phone_number: '*******4444',
      wa_id: '*******5555',
      recipient: '*******6666',
      recipient_id: '*******7777',
    });
    expect(registro.contatos[0].wa_id).toBe('*******8888');
    expect(registro.cliente.phones).toEqual(['*******0001', '*******0002']);
  });

  it('redige telefone que não é texto nem número', () => {
    const telefone = { ddd: '86', numero: '999990000' };
    const registro = registrar({ phone: telefone, a: { from: telefone, b: { phone: telefone } } });

    expect(registro.phone).toBe('[REDACTED]');
    expect(registro.a.from).toBe('[REDACTED]');
    expect(registro.a.b.phone).toBe('[REDACTED]');
  });

  it('ignora maiúsculas no nome da chave', () => {
    const registro = registrar({ a: { b: { CPF: '1', Email: 'ana@exemplo.com' } } });

    expect(registro.a.b).toEqual({ CPF: '[REDACTED]', Email: '[REDACTED]' });
  });

  it('não trava nem estoura a pilha com referência circular', () => {
    const cliente: Record<string, unknown> = { cpf: '11111111111', nome: 'Ana' };
    cliente.self = cliente;
    const lista: unknown[] = [cliente];
    lista.push(lista);

    const registro = registrar({ cliente, lista });
    const linha = JSON.stringify(registro);

    expect(registro.cliente.cpf).toBe('[REDACTED]');
    expect(registro.cliente.nome).toBe('Ana');
    expect(registro.lista[0].cpf).toBe('[REDACTED]');
    expect(linha).toContain('[Circular]');
    expect(linha).not.toContain('11111111111');
  });

  it('repete o mesmo objeto em dois ramos sem tratá-lo como circular', () => {
    const cliente = { cpf: '11111111111' };

    const registro = registrar({ a: cliente, b: [cliente] });

    expect(registro.a.cpf).toBe('[REDACTED]');
    expect(registro.b[0].cpf).toBe('[REDACTED]');
  });

  it('corta o que passa do limite de profundidade sem vazar o conteúdo', () => {
    let fundo: Record<string, unknown> = { cpf: '11111111111' };
    for (let nivel = 0; nivel < PII_MAX_DEPTH + 5; nivel++) fundo = { filho: fundo };

    const linha = JSON.stringify(registrar({ fundo }));

    expect(linha).toContain('[Truncated]');
    expect(linha).not.toContain('11111111111');
  });

  it('mantém intactos Error, Date e Buffer', () => {
    const erro = new Error('falhou');
    const data = new Date('2026-01-02T03:04:05.000Z');

    const registro = registrar({ err: erro, a: { data, buffer: Buffer.from('oi') } });

    expect(registro.err.message).toBe('falhou');
    expect(registro.err.stack).toBe(erro.stack);
    expect(registro.a.data).toBe('2026-01-02T03:04:05.000Z');
    expect(registro.a.buffer).toEqual({ type: 'Buffer', data: [111, 105] });
  });

  it('não altera o objeto do chamador', () => {
    const original = {
      lista: [{ cpf: '11111111111' }],
      a: { b: { email: 'ana@exemplo.com', phone: '5586999990000' } },
    };
    const copia = structuredClone(original);

    registrar(original);

    expect(original).toEqual(copia);
  });

  it('mantém as chaves que não são PII', () => {
    const registro = registrar({ a: { b: { nome: 'Ana', total: 10, ativo: true, nulo: null } } });

    expect(registro.a.b).toEqual({ nome: 'Ana', total: 10, ativo: true, nulo: null });
  });
});

describe('redactPii', () => {
  it('devolve primitivos e instâncias de classe sem copiar', () => {
    const erro = new Error('x');
    const data = new Date();
    const mapa = new Map([['cpf', '1']]);

    expect(redactPii('texto')).toBe('texto');
    expect(redactPii(erro)).toBe(erro);
    expect(redactPii(data)).toBe(data);
    expect(redactPii(mapa)).toBe(mapa);
  });

  it('mantém o ciclo na cópia em vez de voltar ao objeto original', () => {
    const cliente: Record<string, unknown> = { cpf: '1' };
    cliente.self = cliente;

    const copia = redactPii(cliente);

    expect(copia).not.toBe(cliente);
    expect(copia.self).toBe(copia);
    expect(copia.cpf).toBe('[REDACTED]');
    expect(cliente.cpf).toBe('1');
  });

  it('redige objeto sem protótipo', () => {
    const objeto = Object.assign(Object.create(null), { cpf: '1' });

    expect(redactPii(objeto)).toEqual({ cpf: '[REDACTED]' });
  });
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

describe('linha de log completa', () => {
  type CapturedOptions = LoggerOptions & {
    customErrorMessage: (req: object, res: object, err: Error) => string;
  };

  const opcoes = (): CapturedOptions => {
    const provider = (configPino.providers as { provide?: unknown; useValue?: unknown }[]).find(
      item => item.provide === 'pino-params',
    );
    return (provider as { useValue: { pinoHttp: CapturedOptions } }).useValue.pinoHttp;
  };

  function capturar(
    escrever: (logger: pino.Logger, opts: CapturedOptions) => void,
    extra: LoggerOptions = {},
  ): string {
    const linhas: string[] = [];
    const opts = opcoes();
    const logger = pino(
      { ...opts, level: 'trace', ...extra },
      { write: (linha: string) => linhas.push(linha) },
    );
    escrever(logger, opts);
    return linhas.join('');
  }

  it('não solta telefone no msg do log HTTP de erro', () => {
    const erro = new Error('chave inválida 5500000000000');
    const linha = capturar((logger, opts) => {
      const mensagem = opts.customErrorMessage(
        { id: 'abc', method: 'POST', url: '/webhooks/whatsapp' },
        { statusCode: 500 },
        erro,
      );
      logger.error({ err: erro }, mensagem);
    });

    expect(linha).not.toContain('5500000000000');
    expect(JSON.parse(linha).msg).toContain('chave inválida *******0000');
    expect(JSON.parse(linha).err.message).toContain('chave inválida *******0000');
  });

  it('não solta telefone em texto montado à mão nem em argumentos de interpolação', () => {
    const linha = capturar(logger => {
      logger.error('falha para 5500000000000');
      logger.warn('falha %s', '5500000000001');
      logger.info({ ctx: 1 }, 'falha 5500000000002');
    });

    expect(linha).not.toMatch(/55000000000\d\d/);
    expect(linha).toContain('falha para *******0000');
    expect(linha).toContain('falha *******0001');
    expect(linha).toContain('falha *******0002');
  });

  it('censura por nome de campo as propriedades aninhadas do erro e mantém a stack legível', () => {
    const erro = Object.assign(new Error('falha'), {
      nested: { cpf: '00000000000', address: 'Rua Sintética, 0', fundo: { street: 'Rua B' } },
      contatos: [{ email: 'ana@exemplo.test', wa_id: '5500000000009' }],
    });

    const linha = capturar(logger => logger.error({ err: erro }, 'falha'));
    const registro = JSON.parse(linha);

    expect(linha).not.toContain('00000000000');
    expect(linha).not.toContain('Rua Sintética');
    expect(linha).not.toContain('Rua B');
    expect(linha).not.toContain('ana@exemplo.test');
    expect(registro.err.nested.cpf).toBe('[REDACTED]');
    expect(registro.err.nested.address).toBe('[REDACTED]');
    expect(registro.err.contatos[0].wa_id).toBe('*******0009');
    expect(registro.err.stack).toMatch(/pino\.config\.spec\.ts:\d+:\d+/);
  });

  it('não solta telefone nem CPF formatados em message, stack e msg', () => {
    const erro = new Error('falha +55 (00) 00000-0000 cpf 000.000.000-00');

    const linha = capturar(logger => {
      logger.error({ err: erro }, 'ligar para (00) 00000-0000 / 000.000.000-00');
    });
    const registro = JSON.parse(linha);

    expect(linha).not.toMatch(/00000-0000|000\.000\.000-00/);
    expect(registro.msg).toBe('ligar para *******0000 / ***00');
    expect(registro.err.message).toBe('falha *******0000 cpf ***00');
    expect(registro.err.stack).toContain('falha *******0000 cpf ***00');
    expect(registro.err.stack).toMatch(/pino\.config\.spec\.ts:\d+:\d+/);
  });

  it('não solta telefone quando o primeiro argumento é um Error', () => {
    const linha = capturar(logger => logger.error(new Error('falha 5500000000000')));

    expect(linha).not.toContain('5500000000000');
  });

  it('mascara msg vindo no objeto', () => {
    const linha = capturar(logger => logger.info({ msg: '00000000000' }));

    expect(linha).not.toContain('00000000000');
    expect(JSON.parse(linha).msg).toBe('*******0000');
  });

  it('mascara telefone numérico interpolado com %s e %d', () => {
    const linha = capturar(logger => {
      logger.info('a %s', 5500000000001);
      logger.info('b %d', 5500000000002);
    });

    expect(linha).not.toMatch(/55000000000\d\d/);
    expect(linha).toContain('a *******0001');
    expect(linha).toContain('b *******0002');
  });

  it('mascara msg dentro de objeto interpolado com %o', () => {
    const linha = capturar(logger => logger.info('obj %o', { msg: '00000000000' }));

    expect(linha).not.toContain('00000000000');
  });

  it('censura bindings aninhados de logger filho', () => {
    const linha = capturar(logger =>
      logger
        .child({
          a: { b: { cpf: '00000000000', address: 'Rua Sintética, 0', phone: '00000000000' } },
        })
        .info('oi'),
    );

    expect(linha).not.toContain('00000000000');
    expect(linha).not.toContain('Rua Sintética');
    expect(JSON.parse(linha).a.b).toEqual({
      cpf: '[REDACTED]',
      address: '[REDACTED]',
      phone: '*******0000',
    });
  });

  it('mantém intactos time, pid, responseTime, UUID e data ISO e a linha continua JSON', () => {
    const uuid = '123e4567-e89b-12d3-a456-426614174000';
    const iso = '2026-11-30T12:34:56.789Z';
    const linha = capturar(
      logger =>
        logger.info(
          { responseTime: 1234567890123, uuid, iso, porta: 5432 },
          `id ${uuid} em ${iso}`,
        ),
      { base: { pid: process.pid, hostname: 'h' } },
    );
    const registro = JSON.parse(linha);

    expect(linha.endsWith('}\n')).toBe(true);
    expect(registro.time).toBeGreaterThan(1_000_000_000_000);
    expect(linha).toMatch(new RegExp(`"time":${registro.time}[,}]`));
    expect(registro.pid).toBe(process.pid);
    expect(registro.responseTime).toBe(1234567890123);
    expect(registro.porta).toBe(5432);
    expect(registro.uuid).toBe(uuid);
    expect(registro.iso).toBe(iso);
    expect(registro.msg).toBe(`id ${uuid} em ${iso}`);
  });

  it('processa linha de cerca de 1 MB com folga', () => {
    const grande = `${'x'.repeat(1024 * 1024)} 5500000000000`;
    const inicio = performance.now();
    const linha = capturar(logger => logger.info(grande));
    const ms = performance.now() - inicio;

    expect(linha).toContain('*******0000');
    expect(linha).not.toContain('5500000000000');
    expect(ms).toBeLessThan(1000);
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
