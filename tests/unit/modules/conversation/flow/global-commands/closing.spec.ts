import {
  cancelKind,
  isAcknowledgement,
  isGiveUp,
  isThanks,
} from 'src/modules/conversation/flow/global-commands/closing';
import { describe, expect, it } from 'vitest';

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

describe('isAcknowledgement', () => {
  const said = (text: string) => isAcknowledgement({ type: 'text', text });
  const other = (originalType: string) => isAcknowledgement({ type: 'unsupported', originalType });

  it.each([
    'ok',
    'OK!',
    'blz',
    'beleza',
    'certo',
    'show',
    'perfeito',
    'top',
    'fechou',
    'ok blz',
    'tá ok',
    '👍',
    '👍🏽',
    '🙏',
    '🙏🙏',
    '👍 🙏',
    '✅',
    '❤️',
  ])('%s é só um aceno', raw => {
    expect(said(raw)).toBe(true);
  });

  it.each([
    'ok quero mais um',
    'ok, e o preço?',
    'oi',
    'quero gás',
    'beleza, pode mandar mais um',
    'ok blz show top fechou',
    '😡',
    '👍 quero mais um',
    '',
    '   ',
    '1',
  ])('%s não é aceno', raw => {
    expect(said(raw)).toBe(false);
  });

  it('figurinha e reação são aceno; áudio, imagem e localização não', () => {
    expect(other('sticker')).toBe(true);
    expect(other('reaction')).toBe(true);
    expect(other('audio')).toBe(false);
    expect(other('image')).toBe(false);
    expect(other('location')).toBe(false);
    expect(isAcknowledgement({ type: 'unsupported' })).toBe(false);
  });

  it('botão não é aceno', () => {
    expect(isAcknowledgement({ type: 'choice', id: 'order:start' })).toBe(false);
  });

  it('isThanks continua exigindo palavra de agradecimento: ok sozinho não vira despedida', () => {
    expect(isThanks('ok')).toBe(false);
    expect(isThanks('blz')).toBe(false);
  });
});
