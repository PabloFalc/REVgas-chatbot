import type { OrderState } from 'src/modules/conversation/flow/flow.types';
import { msg } from 'src/modules/conversation/flow/messages/messages';
import { text } from 'src/modules/conversation/flow/messages/replies';
import {
  applyField,
  CEP_PATTERN,
  splitNumber,
  unitOnly,
} from 'src/modules/conversation/flow/steps/address/address-fields';
import { describe, expect, it } from 'vitest';

const state: OrderState = { step: 'askAddressField', customer: {}, missingField: 'number' };

describe('splitNumber', () => {
  it.each([
    ['120', '120', ''],
    ['120A', '120A', ''],
    ['120.', '120', ''],
    ['nº 120', '120', ''],
    ['número: 120', '120', ''],
    ['é 120', '120', ''],
    ['casa 3', '3', ''],
    ['lote 7', '7', ''],
    ['120 apto 3', '120', 'apto 3'],
    ['1500, apto 1203 bloco 2', '1500', 'apto 1203 bloco 2'],
    ['10 casa B', '10', 'casa B'],
  ])('"%s" vira número %s e complemento "%s"', (value, number, complement) => {
    expect(splitNumber(value)).toEqual({ number, complement });
  });

  it.each([
    '64000123',
    '64000-123',
    'nº 64000-123',
    '(86) 99912-3456',
    '86 9 9912 3456',
    'apto 12',
    'rua sem numero',
    '',
  ])('"%s" não vira número', value => {
    expect(splitNumber(value)).toBeNull();
  });
});

describe('unitOnly', () => {
  it('não faz nada quando o texto não é só uma unidade', () => {
    expect(unitOnly(state, {}, '120')).toBeNull();
    expect(unitOnly(state, {}, '120 apto 3')).toBeNull();
  });

  it('guarda a unidade como complemento e pede o número de novo', () => {
    const result = unitOnly(state, { street: 'Rua das Flores' }, '  apto   12 ');
    expect(result?.state).toMatchObject({
      step: 'askAddressField',
      missingField: 'number',
      draftAddress: { street: 'Rua das Flores', complement: 'apto 12' },
    });
    expect(result?.replies).toEqual([text(msg.askNumberAfterUnit('apto 12'))]);
  });

  it('junta a unidade ao complemento que já existia', () => {
    const result = unitOnly(state, { complement: 'bloco 2' }, 'ap 5');
    expect(result?.state?.draftAddress?.complement).toBe('bloco 2, ap 5');
  });
});

describe('applyField', () => {
  it('ignora texto vazio', () => {
    expect(applyField({}, 'street', '   ')).toBeNull();
  });

  it('grava rua e bairro sem interpretar', () => {
    expect(applyField({}, 'street', ' Rua das Flores ')).toEqual({ street: 'Rua das Flores' });
    expect(applyField({ street: 'Rua A' }, 'neighborhood', 'Centro')).toEqual({
      street: 'Rua A',
      neighborhood: 'Centro',
    });
  });

  it.each(['s/n', 'S/N', ' s n ', 'sn'])('"%s" vira S/N', value => {
    expect(applyField({}, 'number', value)).toEqual({ number: 'S/N' });
  });

  it('separa o complemento do número e junta ao que já existia', () => {
    expect(applyField({ complement: 'bloco 2' }, 'number', '120 apto 3')).toEqual({
      complement: 'bloco 2, apto 3',
      number: '120',
    });
  });

  it('número sem complemento não cria a chave complement', () => {
    expect(applyField({}, 'number', '120')).toEqual({ number: '120' });
  });

  it('recusa número inválido', () => {
    expect(applyField({}, 'number', '(86) 99912-3456')).toBeNull();
    expect(applyField({}, 'number', 'apto 12')).toBeNull();
  });
});

describe('CEP_PATTERN', () => {
  it.each(['64000123', '64000-123', ' 64000-123 '])('aceita "%s"', value => {
    expect(CEP_PATTERN.test(value)).toBe(true);
  });

  it.each(['6400-123', '64000-12', 'rua 64000123'])('recusa "%s"', value => {
    expect(CEP_PATTERN.test(value)).toBe(false);
  });
});
