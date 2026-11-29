import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { REDACT_PATHS, redactCensor, redactUrl } from './pino.config';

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
