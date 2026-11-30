import { msg } from 'src/modules/conversation/flow/messages/messages';
import { describe, expect, it } from 'vitest';

describe('welcomeBack', () => {
  it.each([
    ['FELIPE DUAN', 'Olá, Felipe! Que bom te ver por aqui. Vamos fazer seu pedido?'],
    ['Maria', 'Olá, Maria! Que bom te ver por aqui. Vamos fazer seu pedido?'],
    ['', 'Olá! Que bom te ver por aqui. Vamos fazer seu pedido?'],
    ['   ', 'Olá! Que bom te ver por aqui. Vamos fazer seu pedido?'],
  ])('%j', (name, expected) => {
    expect(msg.welcomeBack(name)).toBe(expected);
  });
});

describe('mvpNotice', () => {
  it('venda simulada diz que é demonstração e que nada é registrado, entregue ou cobrado', () => {
    expect(msg.mvpNotice(true)).toBe(
      'Este é um ambiente de demonstração do MVP da RevGás. O pedido é só um teste: nada é registrado, entregue ou cobrado.',
    );
  });

  it('live diz que o pedido fica registrado na RevGás, sem entrega e sem cobrança', () => {
    expect(msg.mvpNotice(false)).toBe(
      'Este é um ambiente de testes do MVP da RevGás. O pedido fica registrado no sistema da RevGás para validação, mas nenhuma entrega será feita e nada será cobrado.',
    );
  });

  it('o aviso da saudação entra depois da primeira linha', () => {
    expect(msg.greetingWithNotice('Olá!\nQual é o seu nome?', false)).toBe(
      `Olá!\n${msg.mvpNotice(false)}\nQual é o seu nome?`,
    );
  });
});
