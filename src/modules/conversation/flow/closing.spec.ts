import { describe, expect, it } from 'vitest';
import { cancelKind, isGiveUp, isThanks } from './closing';

describe('isThanks', () => {
  it.each([
    'obrigado',
    'Obrigada!',
    'valeu',
    'show valeu',
    'brigado',
    'blz obrigado',
    'tchau',
    'até mais',
    'até logo, obrigado',
    'muito obrigado',
    'vlw',
    'obg',
    'ok valeu',
  ])('%s é agradecimento ou despedida', raw => {
    expect(isThanks(raw)).toBe(true);
  });

  it.each([
    'obrigado, mas quero 2 p13',
    'valeu, pode confirmar',
    'boa noite',
    'oi',
    'quero gás',
    'tchau, cancela meu pedido',
    '',
  ])('%s não é', raw => {
    expect(isThanks(raw)).toBe(false);
  });
});

describe('isGiveUp', () => {
  it.each([
    'quero pedir não',
    'deixa pra lá',
    'deixa pra la',
    'não quero mais',
    'desisto',
    'esquece',
    'esquece isso',
    'deixa quieto',
    'melhor não',
    'não vou querer mais',
  ])('%s é desistência', raw => {
    expect(isGiveUp(raw)).toBe(true);
  });

  it.each(['não', 'esquece o p13, quero p45', 'não quero esse', 'quero pedir', 'sim'])(
    '%s não é',
    raw => {
      expect(isGiveUp(raw)).toBe(false);
    },
  );
});

describe('cancelKind', () => {
  it.each([
    ['cancelar', 'plain'],
    ['cancela', 'plain'],
    ['cancelar pedido', 'plain'],
    ['quero cancelar', 'plain'],
    ['pode cancelar', 'plain'],
    ['cancelar o último pedido', 'placed'],
    ['quero cancelar o último pedido', 'placed'],
    ['cancelar meu pedido', 'order'],
    ['cancela meu pedido por favor', 'order'],
    ['quero cancelar o pedido que fiz', 'placed'],
    ['cancelar o pedido de ontem', 'placed'],
    ['cancelar pedido 123', 'placed'],
    ['cancelar a compra de hoje', 'placed'],
    ['preciso cancelar a entrega', 'placed'],
  ])('%s é %s', (raw, expected) => {
    expect(cancelKind(raw)).toBe(expected);
  });

  it.each(['quero pedir', 'sim', 'cancelamento', 'não cancela nada'])(
    '%s não é cancelamento',
    raw => {
      expect(cancelKind(raw)).toBeNull();
    },
  );
});
