import {
  isOwnAddressAnswer,
  mentionsOwnAddress,
} from 'src/modules/conversation/flow/understanding/options/own-address';
import {
  isSkip,
  parseQuantity,
  yesNo,
} from 'src/modules/conversation/flow/understanding/options/typed-answers';
import { describe, expect, it } from 'vitest';

describe('yesNo', () => {
  it.each([
    'sim',
    'Sim!',
    's',
    'isso',
    'isso mesmo',
    'pode',
    'pode ser',
    'ok',
    'claro',
    'confirmo',
    'certo',
    'sim, por favor',
    'beleza',
  ])('%s é sim', raw => {
    expect(yesNo(raw)).toBe('yes');
  });

  it.each([
    'não',
    'Nao',
    'n',
    'nao quero',
    'negativo',
    'agora não',
    'não, obrigado',
    'não precisa',
  ])('%s é não', raw => {
    expect(yesNo(raw)).toBe('no');
  });

  it.each(['pix', 'quero 2 botijões', 'sim mas troca o endereço', 'talvez', '', 'por favor'])(
    '%s não é sim nem não',
    raw => {
      expect(yesNo(raw)).toBeNull();
    },
  );
});

describe('isSkip', () => {
  it.each([
    'não',
    'Não preciso',
    'não precisa',
    'sem',
    'sem troco',
    'nenhum',
    'nenhuma',
    'nada',
    'pular',
  ])('%s pula o campo opcional', raw => {
    expect(isSkip(raw)).toBe(true);
  });

  it.each(['sim', '50', 'preciso de troco', 'sem gelo no refri'])('%s não pula', raw => {
    expect(isSkip(raw)).toBe(false);
  });
});

describe('parseQuantity', () => {
  it.each([
    ['3', 3],
    ['quero 3', 3],
    ['2 botijões', 2],
    ['dois', 2],
    ['duas unidades', 2],
    ['um', 1],
    ['quero uma', 1],
    ['só 1', 1],
  ])('%s vira %i', (raw, expected) => {
    expect(parseQuantity(raw)).toBe(expected);
  });

  it.each(['0', 'p13', '2 p13', 'dois ou três', 'mais ou menos', '', '100', '1000'])(
    '%s não vira quantidade',
    raw => {
      expect(parseQuantity(raw)).toBeNull();
    },
  );
});

describe('mentionsOwnAddress', () => {
  it.each([
    'meu endereço',
    'para meu endereço',
    'quero gás para meu endereço',
    'no endereço de sempre',
    'o de sempre',
    'mesmo endereço',
    'esse mesmo',
    'na minha casa',
  ])('%s refere o endereço salvo', raw => {
    expect(mentionsOwnAddress(raw)).toBe(true);
  });

  it.each(['outro endereço', 'em outro endereço, meu amigo', 'rua das flores 10', 'quero gás'])(
    '%s não refere',
    raw => {
      expect(mentionsOwnAddress(raw)).toBe(false);
    },
  );
});

describe('isOwnAddressAnswer', () => {
  it.each([
    'esse',
    'esse mesmo',
    'meu endereço',
    'o de sempre',
    'no meu endereço mesmo',
    'pode ser o mesmo',
    'sim, esse mesmo',
    'minha casa',
  ])('true: %s', raw => {
    expect(isOwnAddressAnswer(raw)).toBe(true);
  });

  it.each([
    'quero p13 para meu endereço',
    'outro endereço',
    'esse não, outro',
    'sim',
    'rua das flores',
    '',
  ])('false: %s', raw => {
    expect(isOwnAddressAnswer(raw)).toBe(false);
  });
});
