import type { FlowInput, OrderState } from 'src/modules/conversation/flow/flow.types';
import { globalCommand } from 'src/modules/conversation/flow/global-commands/global-commands';
import {
  cancellationButton,
  handoffButton,
  offer,
  orderStartButton,
  queueNotice,
} from 'src/modules/conversation/flow/human-handoff/handoff';
import { msg } from 'src/modules/conversation/flow/messages/messages';
import { buttons, text } from 'src/modules/conversation/flow/messages/replies';
import { asks } from 'src/modules/conversation/flow/steps';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createFakeTools,
  FAKE_NOW,
  FAKE_PHONE,
} from '../../../../../support/modules/conversation/flow/testing/fake-tools';

const state: OrderState = { step: 'askName', customer: {} };
const question = { type: 'text', text: 'pergunta da etapa' } as const;

function say(value: string): FlowInput {
  return { phone: FAKE_PHONE, content: { type: 'text', text: value } };
}

const originalAsk = asks.askName;

afterEach(() => {
  asks.askName = originalAsk;
});

describe('globalCommand', () => {
  it('cancelar durante creatingSale mantém o pedido e avisa que está em andamento', async () => {
    const creating: OrderState = {
      step: 'creatingSale',
      customer: {},
      saleAttemptAt: FAKE_NOW.toISOString(),
    };
    const saleAttemptStatus = vi.fn(async () => 'pending' as const);
    const tools = createFakeTools({ saleAttemptStatus });
    const result = await globalCommand(creating, say('cancelar'), tools);
    expect(result).toEqual({ state: creating, replies: [text(msg.saleInProgress)] });
    expect(saleAttemptStatus).toHaveBeenCalledOnce();
    expect(tools.calls).toEqual([]);
  });

  it('cancelar durante creatingSale incerto chama atendente e não diz que cancelou', async () => {
    const creating: OrderState = {
      step: 'creatingSale',
      customer: { id: 1 },
      saleAttemptAt: FAKE_NOW.toISOString(),
    };
    const saleAttemptStatus = vi.fn(async () => 'uncertain' as const);
    const tools = createFakeTools({ saleAttemptStatus });
    const result = await globalCommand(creating, say('cancelar'), tools);
    expect(result).toEqual({ state: creating, replies: [text(msg.saleUncertain)] });
    expect(saleAttemptStatus).toHaveBeenCalledOnce();
    expect(tools.calls.map(call => call.name)).toEqual(['requestHandoff']);
    expect(tools.calls[0].args[0]).toMatchObject({ reason: 'sale_uncertain' });
    expect(tools.calls).not.toContainEqual({ name: 'track', args: [{ name: 'order_cancelled' }] });
  });

  it('cancelar em saleFailed com venda já criada devolve o número da venda', async () => {
    const failed: OrderState = {
      step: 'saleFailed',
      customer: { id: 1 },
      address: {
        street: 'Rua A',
        number: '1',
        neighborhood: 'Centro',
        city: 'Teresina',
        state: 'PI',
      },
      product: { id: 1, name: 'Botijão P13' },
      quantity: 1,
      payment: { type: 'PIX', label: 'Pix' },
      quote: { unitPrice: 110, total: 110 },
      saleAttemptAt: '2026-10-21T15:00:00.000Z',
    };
    const found = await globalCommand(
      failed,
      say('cancelar'),
      createFakeTools({ findRecentSale: async () => 321 }),
    );
    expect(found).toEqual({
      state: null,
      replies: [text(`${msg.saleCreated(321, 110)}\n${msg.saleClosing}`)],
      saleId: 321,
    });
    const none = await globalCommand(failed, say('cancelar'), createFakeTools());
    expect(none).toEqual({ state: null, replies: [text(msg.cancelled)] });
  });

  it('cancelar o rascunho diz que nada foi enviado', async () => {
    const result = await globalCommand(state, say('cancelar'), createFakeTools());
    expect(result).toEqual({ state: null, replies: [text(msg.draftDiscarded)] });
    expect(msg.draftDiscarded).toBe(
      'Pronto, descartei este pedido. Nada foi enviado à revenda. É só mandar mensagem quando quiser pedir.',
    );
  });

  it('cancelar sem estado oferece atendente em vez de afirmar cancelamento', async () => {
    const result = await globalCommand(null, say('cancelar'), createFakeTools());
    expect(result).toEqual({
      state: null,
      replies: [buttons(msg.cancelNeedsAgent, [cancellationButton()])],
    });
  });

  it('encaminha cancelamento de venda registrada sem chamar cancelamento ERP', async () => {
    const tools = createFakeTools();
    const offered = await globalCommand(null, say('cancelar'), tools);
    const reply = offered?.replies[0];
    if (reply?.type !== 'buttons') throw new Error('expected buttons');
    const tap: FlowInput = {
      phone: FAKE_PHONE,
      content: { type: 'choice', id: reply.buttons[0].id },
    };
    const result = await globalCommand(null, tap, tools);
    expect(result).toEqual({
      state: null,
      replies: [text(msg.cancellationForwarded), text(msg.handoffQueued)],
    });
    expect(tools.calls).toEqual([
      {
        name: 'requestHandoff',
        args: [{ phone: FAKE_PHONE, reason: 'sale_cancellation', summary: null }],
      },
    ]);

    const offline = createFakeTools({
      requestHandoff: async () => ({ status: 'unavailable', open: true, nextOpening: null }),
    });
    const fallback = await globalCommand(null, tap, offline);
    expect(fallback).toEqual({ state: null, replies: [text('Fale com a revenda: 86999990000.')] });
  });

  it('botão antigo de cancelar pedido sem estado oferece atendente em vez de saudação', async () => {
    const tap: FlowInput = { phone: FAKE_PHONE, content: { type: 'choice', id: 'summary:cancel' } };
    const result = await globalCommand(null, tap, createFakeTools());
    expect(result).toEqual({
      state: null,
      replies: [buttons(msg.cancelNeedsAgent, [cancellationButton()])],
    });
  });

  it('botão antigo de cancelamento com rascunho em andamento não abre atendimento', async () => {
    const tools = createFakeTools();
    const tap: FlowInput = {
      phone: FAKE_PHONE,
      content: { type: 'choice', id: 'handoff:cancellation' },
    };
    const result = await globalCommand(state, tap, tools);
    expect(result).toBeNull();
    expect(tools.calls).toEqual([]);
  });

  it.each(['cancelar', 'Cancelar', 'CANCELA', 'cancelar pedido'])(
    '%s apaga o pedido',
    async word => {
      const result = await globalCommand(state, say(word), createFakeTools());
      expect(result).toEqual({ state: null, replies: [text(msg.draftDiscarded)] });
    },
  );

  it('cancelar sem venda registra order_cancelled', async () => {
    const tools = createFakeTools();
    await globalCommand(state, say('cancelar'), tools);
    expect(tools.calls).toContainEqual({ name: 'track', args: [{ name: 'order_cancelled' }] });
  });

  it('cancelar sem pedido não registra order_cancelled', async () => {
    const tools = createFakeTools();
    await globalCommand(null, say('cancelar'), tools);
    expect(tools.calls).not.toContainEqual({ name: 'track', args: [{ name: 'order_cancelled' }] });
  });

  it('cancelar dentro de uma frase maior não cancela', async () => {
    expect(
      await globalCommand(state, say('não quero cancelar nada'), createFakeTools()),
    ).toBeNull();
  });

  it.each(['atendente', 'quero falar com um atendente', 'Humano'])(
    '%s pede atendente e mantém o estado',
    async word => {
      const tools = createFakeTools();
      const result = await globalCommand(state, say(word), tools);
      expect(result).toEqual({ state, replies: [queueNotice(msg.handoffQueued)] });
      expect(tools.calls[0].args[0]).toMatchObject({
        phone: FAKE_PHONE,
        reason: 'customer_request',
      });
    },
  );

  it('botão de atendente em saleFailed usa o motivo sale_failed', async () => {
    const failed: OrderState = { step: 'saleFailed', customer: { id: 1 } };
    const tools = createFakeTools();
    const result = await globalCommand(
      failed,
      { phone: FAKE_PHONE, content: { type: 'choice', id: 'handoff:request' } },
      tools,
    );
    expect(result?.state).toEqual(failed);
    expect(tools.calls[0].args[0]).toMatchObject({ reason: 'sale_failed' });
  });

  it('"atendente" digitado em saleFailed usa o motivo sale_failed', async () => {
    const failed: OrderState = { step: 'saleFailed', customer: { id: 1 } };
    const tools = createFakeTools();
    await globalCommand(failed, say('quero falar com um atendente'), tools);
    expect(tools.calls[0].args[0]).toMatchObject({ reason: 'sale_failed' });
  });

  it('botão de atendente em outra etapa usa customer_request', async () => {
    const tools = createFakeTools();
    await globalCommand(
      state,
      { phone: FAKE_PHONE, content: { type: 'choice', id: 'handoff:request' } },
      tools,
    );
    expect(tools.calls[0].args[0]).toMatchObject({ reason: 'customer_request' });
  });

  it('atendente indisponível mostra o telefone da revenda', async () => {
    const tools = createFakeTools({
      requestHandoff: async () => ({ status: 'unavailable', open: true, nextOpening: null }),
    });
    const result = await globalCommand(null, say('atendente'), tools);
    expect(result).toEqual({ state: null, replies: [text('Fale com a revenda: 86999990000.')] });
  });

  it.each(['desconto', 'tem promoção?', 'tem mais barato'])(
    '%s responde e repete a pergunta',
    async word => {
      asks.askName = async current => ({ state: current, replies: [question] });
      const result = await globalCommand(state, say(word), createFakeTools());
      expect(result).toEqual({ state, replies: [text(msg.noDiscount), question] });
    },
  );

  it('mantém o estado devolvido pela pergunta da etapa', async () => {
    const refreshed: OrderState = { ...state, boughtProductIds: [7] };
    asks.askName = async () => ({ state: refreshed, replies: [question] });
    const result = await globalCommand(state, say('desconto'), createFakeTools());
    expect(result?.state).toBe(refreshed);
  });

  it('desconto sem pedido em andamento responde só o aviso', async () => {
    const result = await globalCommand(null, say('desconto'), createFakeTools());
    expect(result).toEqual({ state: null, replies: [text(msg.noDiscount)] });
  });

  it('mídia não suportada avisa e repete a pergunta', async () => {
    asks.askName = async current => ({ state: current, replies: [question] });
    const result = await globalCommand(
      state,
      { phone: FAKE_PHONE, content: { type: 'unsupported' } },
      createFakeTools(),
    );
    expect(result).toEqual({ state, replies: [offer(msg.textOnly), question] });
  });

  it('áudio sem pedido em andamento começa pela saudação', async () => {
    const result = await globalCommand(
      null,
      { phone: '5500000000000', content: { type: 'unsupported' } },
      createFakeTools(),
    );
    expect(result?.replies).toEqual([text(msg.welcomeNew)]);
  });

  it('emergência sem estado, no meio do pedido e em creatingSale: aviso + handoff, estado igual', async () => {
    const creating: OrderState = { step: 'creatingSale', customer: {} };
    for (const current of [null, state, creating]) {
      const tools = createFakeTools();
      const result = await globalCommand(current, say('o botijão está vazando!'), tools);
      expect(result).toEqual({
        state: current,
        replies: [text(msg.emergency), text(msg.handoffQueued)],
      });
      expect(tools.calls.map(call => call.name)).toEqual(['requestHandoff']);
      expect(tools.calls[0].args[0]).toMatchObject({ phone: FAKE_PHONE, reason: 'emergency' });
    }
  });

  it.each([
    ['fila fechada', { status: 'queued', open: false, nextOpening: null }],
    ['já na fila', { status: 'alreadyQueued', open: true, nextOpening: null }],
    ['já ativo', { status: 'active', open: true, nextOpening: null }],
    ['indisponível', { status: 'unavailable', open: true, nextOpening: null }],
  ] as const)(
    'emergência com handoff %s mantém msg.emergency como primeira resposta',
    async (_n, outcome) => {
      const tools = createFakeTools({ requestHandoff: async () => outcome as never });
      const result = await globalCommand(state, say('cheiro de gás'), tools);
      expect(result?.replies[0]).toEqual(text(msg.emergency));
      expect(result?.replies.length).toBeGreaterThan(1);
      expect(result?.state).toEqual(state);
    },
  );

  it('emergência vem antes de cancelar e de atendente', async () => {
    const tools = createFakeTools();
    const result = await globalCommand(state, say('atendente, vazamento de gás'), tools);
    expect(result?.replies[0]).toEqual(text(msg.emergency));
    expect(tools.calls[0].args[0]).toMatchObject({ reason: 'emergency' });
  });

  it('order:start sem estado começa o pedido', async () => {
    const result = await globalCommand(
      null,
      { phone: '5500000000000', content: { type: 'choice', id: 'order:start' } },
      createFakeTools(),
    );
    expect(result?.replies).toEqual([text(msg.welcomeNew)]);
  });

  it('order:start com estado repete a pergunta da etapa', async () => {
    asks.askName = async current => ({ state: current, replies: [question] });
    const result = await globalCommand(
      state,
      { phone: FAKE_PHONE, content: { type: 'choice', id: 'order:start' } },
      createFakeTools(),
    );
    expect(result).toEqual({ state, replies: [question] });
  });

  it('texto comum e botão não são comandos globais', async () => {
    const tools = createFakeTools();
    expect(await globalCommand(state, say('Maria da Silva'), tools)).toBeNull();
    const button = { phone: FAKE_PHONE, content: { type: 'choice', id: 'qty:1' } } as const;
    expect(await globalCommand(state, button, tools)).toBeNull();
  });
  describe('palavrão no texto, sem IA', () => {
    const named: OrderState = { step: 'askCpf', customer: { name: 'Maria da Silva' } };

    it('no askName não vira nome: ofensa e repete a pergunta, sem IA', async () => {
      asks.askName = async current => ({ state: current, replies: [question] });
      const tools = createFakeTools();
      const interpret = vi.spyOn(tools, 'interpret');
      const result = await globalCommand(state, say('vai te fuder filho da puta'), tools);
      expect(result).toEqual({ state, replies: [text(msg.offense), question] });
      expect(interpret).not.toHaveBeenCalled();
      expect(tools.calls.map(call => call.name)).toContain('registerOffense');
    });

    it('da 2ª ofensa em diante oferece o atendente', async () => {
      const result = await globalCommand(
        named,
        say('cono viado'),
        createFakeTools({ registerOffense: async () => 2 }),
      );
      expect(result?.state).toEqual(named);
      expect(result?.replies[0]).toEqual(offer(msg.offense));
      expect(result?.replies).toHaveLength(2);
    });

    it('na primeira mensagem responde com o botão "Fazer pedido", sem criar pedido', async () => {
      const result = await globalCommand(null, say('porra'), createFakeTools());
      expect(result).toEqual({
        state: null,
        replies: [buttons(msg.offense, [orderStartButton()])],
      });
      const again = await globalCommand(
        null,
        say('porra'),
        createFakeTools({ registerOffense: async () => 2 }),
      );
      expect(again?.replies).toEqual([buttons(msg.offense, [handoffButton(), orderStartButton()])]);
    });

    it('emergência vem antes do palavrão', async () => {
      const result = await globalCommand(
        state,
        say('tá vazando a porra do gás'),
        createFakeTools(),
      );
      expect(result?.replies[0]).toEqual(text(msg.emergency));
    });

    it('nome de rua com pedaço de palavrão não é ofensa', async () => {
      expect(await globalCommand(state, say('Rua Fodor Cunha'), createFakeTools())).toBeNull();
    });
  });

  describe('compreensão tolerante', () => {
    it('"quero pedir não" com pedido em andamento cancela com cordialidade', async () => {
      const tools = createFakeTools();
      const result = await globalCommand(state, say('quero pedir não'), tools);
      expect(result).toEqual({ state: null, replies: [text(msg.draftDiscarded)] });
      expect(tools.calls.filter(call => call.name === 'interpret')).toEqual([]);
    });

    it('desistência sem pedido responde cordial e não inicia fluxo', async () => {
      const result = await globalCommand(null, say('deixa pra lá'), createFakeTools());
      expect(result).toEqual({ state: null, replies: [text(msg.giveUpIdle)] });
    });

    it.each(['quero cancelar o último pedido', 'cancelar o pedido que fiz ontem'])(
      '"%s" vai para atendente sem cancelar e sem virar status',
      async raw => {
        const tools = createFakeTools();
        const result = await globalCommand(null, say(raw), tools);
        expect(result?.replies[0]).toEqual(text(msg.cancellationForwarded));
        expect(tools.calls).toContainEqual({
          name: 'requestHandoff',
          args: [{ phone: FAKE_PHONE, reason: 'sale_cancellation', summary: null }],
        });
        expect(tools.calls.map(call => call.name)).not.toContain('orderStatus');
      },
    );

    it('"cancelar meu pedido" sem pedido em andamento encaminha direto ao atendente', async () => {
      const tools = createFakeTools();
      const result = await globalCommand(null, say('cancelar meu pedido'), tools);
      expect(result?.replies[0]).toEqual(text(msg.cancellationForwarded));
    });

    it('cancelar o último pedido com rascunho aberto não descarta o rascunho', async () => {
      const tools = createFakeTools();
      const result = await globalCommand(state, say('quero cancelar o último pedido'), tools);
      expect(result?.state).toEqual(state);
      expect(result?.replies[0]).toEqual(text(msg.cancellationForwarded));
    });

    it.each(['show valeu', 'obrigado', 'brigado', 'tchau', 'blz obrigado'])(
      '"%s" sem pedido encerra cordial, sem LLM e sem oferecer repetir',
      async raw => {
        const tools = createFakeTools();
        const result = await globalCommand(null, say(raw), tools);
        expect(result).toEqual({ state: null, replies: [text(msg.farewell)] });
        expect(tools.calls).toEqual([]);
      },
    );

    it('agradecimento com pedido em andamento lembra onde parou', async () => {
      asks.askName = async () => ({ state, replies: [question] });
      const result = await globalCommand(state, say('obrigado'), createFakeTools());
      expect(result).toEqual({ state, replies: [text(msg.thanksResume), question] });
    });
  });

  describe('modo dúvida', () => {
    const asked = '2026-10-21T14:58:00.000Z';
    const onNumber: OrderState = {
      step: 'askAddressField',
      customer: { name: 'Joana Lima', cpf: '12345678909' },
      missingField: 'number',
      draftAddress: { street: 'Rua das Flores', city: 'Teresina', state: 'PI' },
    };
    const resume = { id: 'order:start', title: msg.resumeOrder };

    it('"esquece, vamos voltar" no número guarda o rascunho e entra no modo dúvida', async () => {
      const tools = createFakeTools();
      const result = await globalCommand(onNumber, say('esquece, vamos voltar'), tools);
      expect(result).toEqual({
        state: { ...onNumber, questionModeSince: FAKE_NOW.toISOString() },
        replies: [buttons(msg.pauseOrder, [resume])],
      });
      expect(tools.calls).toEqual([]);
    });

    it.each(['vamos voltar', 'voltar', 'volta', 'pera', 'peraí', 'espera', 'calma', 'pausa'])(
      '"%s" pausa o pedido sem descartar nada',
      async phrase => {
        const result = await globalCommand(onNumber, say(phrase), createFakeTools());
        expect(result?.state).toEqual({ ...onNumber, questionModeSince: FAKE_NOW.toISOString() });
        expect(result?.replies).toEqual([buttons(msg.pauseOrder, [resume])]);
      },
    );

    it('pausa sem pedido em andamento não é comando', async () => {
      expect(await globalCommand(null, say('vamos voltar'), createFakeTools())).toBeNull();
    });

    it('Continuar pedido sai do modo dúvida e repete a pergunta da etapa', async () => {
      asks.askName = async current => ({ state: current, replies: [question] });
      const result = await globalCommand(
        { ...state, questionModeSince: asked },
        { phone: FAKE_PHONE, content: { type: 'choice', id: 'order:start' } },
        createFakeTools(),
      );
      expect(result).toEqual({ state, replies: [question] });
    });

    it('"esquece" sozinho no modo dúvida continua descartando o rascunho', async () => {
      for (const phrase of ['esquece', 'deixa pra lá']) {
        const result = await globalCommand(
          { ...onNumber, questionModeSince: asked },
          say(phrase),
          createFakeTools(),
        );
        expect(result).toEqual({ state: null, replies: [text(msg.draftDiscarded)] });
      }
    });

    it('agradecimento no modo dúvida repete a pergunta e encerra o modo', async () => {
      asks.askName = async current => ({ state: current, replies: [question] });
      const result = await globalCommand(
        { ...state, questionModeSince: asked },
        say('obrigado'),
        createFakeTools(),
      );
      expect(result).toEqual({ state, replies: [text(msg.thanksResume), question] });
    });
  });
});
