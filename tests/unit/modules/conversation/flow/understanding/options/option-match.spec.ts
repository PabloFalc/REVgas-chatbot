import {
  matchOption,
  type OptionSpec,
  wordsOf,
} from 'src/modules/conversation/flow/understanding/options/option-match';
import { describe, expect, it } from 'vitest';

const payments: OptionSpec[] = [
  { id: 'PIX', labels: ['Pix'] },
  { id: 'MONEY', labels: ['Dinheiro', 'especie'] },
  { id: 'CARTAO_DE_CREDITO', labels: ['Cartão de crédito'] },
  { id: 'CARTAO_DE_DEBITO', labels: ['Cartão de débito'] },
];

const products: OptionSpec[] = [
  { id: '1', labels: ['Botijão P13'] },
  { id: '2', labels: ['Botijão P45'] },
  { id: '3', labels: ['Água mineral 20L'] },
];

function idOf(raw: string, options: OptionSpec[]) {
  const result = matchOption(raw, options);
  return result.kind === 'match' ? result.id : result.kind;
}

describe('wordsOf', () => {
  it('normaliza acento, caixa, pontuação e separa letra de número', () => {
    expect(wordsOf('  Cartão, de DÉBITO!! ')).toEqual(['cartao', 'de', 'debito']);
    expect(wordsOf('13kg')).toEqual(['13', 'kg']);
    expect(wordsOf('P13')).toEqual(['p', '13']);
    expect(wordsOf('1º')).toEqual(['1']);
  });
});

describe('matchOption por posição', () => {
  it.each([
    ['1', 'PIX'],
    ['2', 'MONEY'],
    ['opção 3', 'CARTAO_DE_CREDITO'],
    ['opcao 4', 'CARTAO_DE_DEBITO'],
    ['a segunda', 'MONEY'],
    ['o primeiro', 'PIX'],
    ['número 2', 'MONEY'],
    ['2ª', 'MONEY'],
    ['a terceira opção', 'CARTAO_DE_CREDITO'],
  ])('%s escolhe %s', (raw, expected) => {
    expect(idOf(raw, payments)).toBe(expected);
  });

  it('número fora da lista não escolhe por posição', () => {
    expect(idOf('9', payments)).toBe('none');
  });

  it('opção sem ordinal não é escolhida por número', () => {
    const options: OptionSpec[] = [
      { id: 'a', labels: ['Rua A'] },
      { id: 'new', labels: ['Outro endereço'], ordinal: false },
    ];
    expect(idOf('2', options)).toBe('none');
    expect(idOf('1', options)).toBe('a');
  });

  it('número solto fora da lista casa com o número do produto', () => {
    expect(idOf('13', products)).toBe('1');
    expect(idOf('45', products)).toBe('2');
  });
});

describe('matchOption por rótulo', () => {
  it.each([
    ['Pix', 'PIX'],
    ['pix', 'PIX'],
    ['PIX!', 'PIX'],
    ['cartão de débito', 'CARTAO_DE_DEBITO'],
    ['cartao de debito', 'CARTAO_DE_DEBITO'],
    ['débito', 'CARTAO_DE_DEBITO'],
    ['debito', 'CARTAO_DE_DEBITO'],
    ['crédito', 'CARTAO_DE_CREDITO'],
    ['credito', 'CARTAO_DE_CREDITO'],
    ['especie', 'MONEY'],
    ['vou pagar no pix', 'PIX'],
    ['pode ser dinheiro', 'MONEY'],
    ['no cartão de crédito mesmo', 'CARTAO_DE_CREDITO'],
  ])('%s escolhe %s', (raw, expected) => {
    expect(idOf(raw, payments)).toBe(expected);
  });
});

describe('matchOption com erro de digitação', () => {
  it.each([
    ['dinehiro', 'MONEY'],
    ['dinheirro', 'MONEY'],
    ['credto', 'CARTAO_DE_CREDITO'],
    ['debto', 'CARTAO_DE_DEBITO'],
  ])('%s escolhe %s', (raw, expected) => {
    expect(idOf(raw, payments)).toBe(expected);
  });

  it('palavra curta não aceita erro de digitação', () => {
    expect(idOf('pox', payments)).toBe('none');
  });

  it('número nunca aceita erro de digitação', () => {
    expect(idOf('14', products)).toBe('none');
    expect(idOf('p14', products)).toBe('none');
  });

  it('erro que aproxima de duas opções não escolhe', () => {
    const options: OptionSpec[] = [
      { id: 'a', labels: ['Cartão de crédito'] },
      { id: 'b', labels: ['Cartão de crédito empresarial'] },
    ];
    expect(idOf('cartao de credto', options)).toBe('ambiguous');
  });
});

describe('matchOption com ambiguidade', () => {
  it('termo que cabe em duas opções não escolhe', () => {
    const result = matchOption('cartão', payments);
    expect(result).toEqual({ kind: 'ambiguous', ids: ['CARTAO_DE_CREDITO', 'CARTAO_DE_DEBITO'] });
  });

  it('texto genérico sem termo distintivo é ambíguo entre todas', () => {
    expect(matchOption('quero gás', products)).toEqual({
      kind: 'ambiguous',
      ids: ['1', '2', '3'],
    });
    expect(idOf('botijão', products)).toBe('ambiguous');
    expect(idOf('gás', products)).toBe('ambiguous');
  });

  it('com uma única opção, o termo genérico não escolhe nem vira ambíguo', () => {
    expect(idOf('quero gás', [{ id: '1', labels: ['Botijão P13'] }])).toBe('none');
  });
});

describe('matchOption de produto', () => {
  it.each([
    ['13kg', '1'],
    ['p13', '1'],
    ['P 13', '1'],
    ['quero o p13', '1'],
    ['botijão p45', '2'],
    ['45', '2'],
    ['água', '3'],
    ['agua mineral', '3'],
    ['20l', '3'],
  ])('%s escolhe %s', (raw, expected) => {
    expect(idOf(raw, products)).toBe(expected);
  });

  it('palavra desconhecida junto com termo válido não escolhe', () => {
    expect(idOf('13kg para a rua das flores', products)).toBe('none');
    expect(idOf('quero 2 p13', products)).toBe('none');
  });

  it('termos de produtos diferentes não escolhem', () => {
    expect(idOf('p13 e água', products)).toBe('none');
  });
});

describe('matchOption sem resposta', () => {
  it('texto vazio ou lista vazia não escolhe', () => {
    expect(matchOption('   ', payments)).toEqual({ kind: 'none' });
    expect(matchOption('pix', [])).toEqual({ kind: 'none' });
    expect(matchOption('???', payments)).toEqual({ kind: 'none' });
  });

  it('assunto sem relação não escolhe', () => {
    expect(idOf('qual o horário de vocês', payments)).toBe('none');
  });
});
