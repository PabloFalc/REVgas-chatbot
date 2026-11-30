import {
  isPausePhrase,
  questionSignal,
} from 'src/modules/conversation/flow/understanding/question/question-signal';
import { describe, expect, it } from 'vitest';

describe('questionSignal', () => {
  it.each([
    'Quias dúbidas voce pode tirar para mim?',
    'Quais dúvidas voce pode tiar apra mim',
    'mano, tire minhas dúvidas',
    'meu deus, quero tirar dúvidas',
    'quero tirar dúvidas',
    'quais dúvidas você pode tirar',
  ])('reconhece as frases do teste de 28/11 como dúvida forte (%s)', phrase => {
    expect(questionSignal(phrase)).toBe('strong');
  });

  it.each([
    'liste para mim as dúvidas que pode tirar de mim',
    'vocês entregam no domingo?',
    'qual o horário',
    'como funciona o vale-gás',
    'quanto custa a entrega',
    'quando chega',
    'onde fica a revenda',
    'vcs aceitam cartão',
    'posso pagar na entrega',
    'tenho uma pergunta sobre o botijão',
    'Rua das Flores?',
  ])('sinal fraco de dúvida (%s)', phrase => {
    expect(questionSignal(phrase)).toBe('weak');
  });

  it.each([
    'Rua das Flores',
    'Av. Frei Serafim, 910',
    'Rua Paraíba',
    'Quadra 12 Casa 3',
    'Centro',
    '910',
    'S/N',
    'Rua Doce',
    '',
  ])('não confunde endereços com dúvida (%s)', phrase => {
    expect(questionSignal(phrase)).toBe('none');
  });
});

describe('isPausePhrase', () => {
  it.each([
    'esquece, vamos voltar',
    'vamos voltar',
    'voltar',
    'volta',
    'pera',
    'peraí',
    'espera',
    'calma',
    'pausa',
    'Esquece, pera',
  ])('reconhece "%s" como pausa', phrase => {
    expect(isPausePhrase(phrase)).toBe(true);
  });

  it.each([
    'esquece',
    'esquece isso',
    'deixa pra lá',
    'vamos voltar para a rua das flores',
    'Rua Voltar',
    'espera que eu vou ver o número',
    '',
  ])('reconhece frase de pausa só como mensagem inteira e não pega "%s"', phrase => {
    expect(isPausePhrase(phrase)).toBe(false);
  });
});
