import {
  RevgasUnauthorizedError,
  RevgasUnavailableError,
} from 'src/core/errors/revgas/revgas.errors';
import type { Interpretation } from 'src/modules/assistant/contracts/assistant.types';
import { runFlow } from 'src/modules/conversation/flow/flow';
import {
  type FlowInput,
  type FlowTools,
  type OrderState,
  ToolError,
} from 'src/modules/conversation/flow/flow.types';
import { msg } from 'src/modules/conversation/flow/messages/messages';
import { text } from 'src/modules/conversation/flow/messages/replies';
import { asks, handlers } from 'src/modules/conversation/flow/steps/index';
import { cancelAfterFailedSale } from 'src/modules/conversation/flow/steps/summary/sale-recovery';
import type { HandoffRequest } from 'src/modules/handoff/contracts/handoff.types';
import { handoffNote } from 'src/modules/handoff/contracts/handoff-note';
import {
  SaleAlreadyRegisteredError,
  type SaleAttemptStatus,
  SaleAttemptStoreError,
  type SaleOrder,
  SaleRejectedError,
  SaleUncertainError,
} from 'src/modules/order/contracts/order.types';
import { describe, expect, it, vi } from 'vitest';
import {
  createFakeTools,
  FAKE_NOW,
  FAKE_PHONE,
} from '../../../../../../support/modules/conversation/flow/testing/fake-tools';

const pick = (id: string): FlowInput => ({
  phone: FAKE_PHONE,
  content: { type: 'choice', id, title: id },
});

const address = {
  street: 'Rua das Flores',
  number: '120',
  neighborhood: 'Centro',
  city: 'Teresina',
  state: 'PI',
};

const CONFIRM = 'summary:confirm:1';

const pix = { type: 'PIX', label: 'Pix' };
const money = { type: 'MONEY', label: 'Dinheiro' };

const base: OrderState = {
  step: 'summary',
  revision: 1,
  purchaseStarted: true,
  customer: { id: 1, name: 'Maria da Silva', tagId: null },
  addresses: [address],
  address,
  product: { id: 1, name: 'Botijão P13' },
  quantity: 1,
  payment: pix,
  quote: { unitPrice: 110, total: 110 },
};

const order = {
  customerId: 1,
  address,
  productId: 1,
  productName: 'Botijão P13',
  quantity: 1,
  unitPrice: 110,
  paymentType: 'PIX',
  total: 110,
};

function recording(overrides: Partial<FlowTools> = {}) {
  const sales: { order: SaleOrder; checkpointsBefore: number }[] = [];
  const checkpoints: OrderState[] = [];
  const quoteOptions: unknown[] = [];
  const tools = createFakeTools({
    quote: async (_customer, _productId, _paymentType, quantity, options) => {
      quoteOptions.push(options);
      return { unitPrice: 110, total: 110 * quantity };
    },
    checkpoint: async state => {
      checkpoints.push(state);
    },
    createSale: async order => {
      sales.push({ order, checkpointsBefore: checkpoints.length });
      return 4521;
    },
    ...overrides,
  });
  return { tools, sales, checkpoints, quoteOptions };
}

function trackedEvents(tools: { calls: { name: string; args: unknown[] }[] }): unknown[] {
  return tools.calls.filter(call => call.name === 'track').map(call => call.args[0]);
}

function callNames(calls: { name: string }[]): string[] {
  return calls.map(call => call.name);
}

function handoffRequests(calls: { name: string; args: unknown[] }[]): HandoffRequest[] {
  return calls
    .filter(call => call.name === 'requestHandoff')
    .map(call => call.args[0] as HandoffRequest);
}

function expectUncertainHandoff(calls: { name: string; args: unknown[] }[]) {
  const [request, ...others] = handoffRequests(calls);
  expect(others).toEqual([]);
  expect(request).toMatchObject({ phone: FAKE_PHONE, reason: 'sale_uncertain' });
  const note = JSON.stringify(request.summary);
  expect(note).not.toContain('Maria');
  expect(note).not.toContain('Rua das Flores');
  expect(note).not.toContain('123');
  expect(note).not.toContain(FAKE_PHONE);
}

function expectNoRetryButton(replies: { type: string }[]) {
  expect(replies.some(reply => reply.type === 'buttons')).toBe(false);
}

describe('summary', () => {
  it('mostra o resumo com confirmar e corrigir', async () => {
    const result = await asks.summary?.(base, createFakeTools());
    const reply = result?.replies[0];
    if (reply?.type !== 'buttons') throw new Error('expected buttons');
    expect(reply.body).toBe(msg.summary(base));
    expect(reply.buttons.map(b => b.id)).toEqual([
      'summary:confirm:1',
      'summary:fix',
      'summary:cancel',
    ]);
  });

  it('inclui botão de cancelar no resumo', async () => {
    const shown = await asks.summary?.(base, createFakeTools());
    const reply = shown?.replies[0];
    if (reply?.type !== 'buttons') throw new Error('expected buttons');
    expect(reply.buttons).toContainEqual({ id: 'summary:cancel', title: msg.cancelOrder });
    const tools = createFakeTools();
    const result = await handlers.summary?.(base, pick('summary:cancel'), tools);
    expect(result).toEqual({ state: null, replies: [text(msg.draftDiscarded)] });
    expect(tools.calls).toEqual([{ name: 'track', args: [{ name: 'order_cancelled' }] }]);
  });

  it('primeiro resumo de um estado sem revisão começa na revisão 1', async () => {
    const { revision: _revision, ...legacy } = base;
    const result = await asks.summary?.(legacy, createFakeTools());
    const reply = result?.replies[0];
    if (reply?.type !== 'buttons') throw new Error('expected buttons');
    expect(result?.state?.revision).toBe(1);
    expect(reply.buttons.map(b => b.id)).toEqual([
      'summary:confirm:1',
      'summary:fix',
      'summary:cancel',
    ]);
  });

  it('reexibir o resumo sem mudança mantém a revisão', async () => {
    const result = await asks.summary?.({ ...base, revision: 4 }, createFakeTools());
    const reply = result?.replies[0];
    if (reply?.type !== 'buttons') throw new Error('expected buttons');
    expect(result?.state?.revision).toBe(4);
    expect(reply.buttons.map(b => b.id)).toEqual([
      'summary:confirm:4',
      'summary:fix',
      'summary:cancel',
    ]);
  });

  it('ignora confirmação com revisão anterior', async () => {
    const tools = createFakeTools();
    const shown = await asks.summary?.(base, tools);
    const oldButton = shown?.replies[0].type === 'buttons' ? shown.replies[0].buttons[0].id : '';
    expect(oldButton).toBe('summary:confirm:1');

    const fixing = await handlers.summary?.(shown?.state as OrderState, pick('summary:fix'), tools);
    const choosing = await handlers.chooseCorrection?.(
      fixing?.state as OrderState,
      pick('fix:address'),
      tools,
    );
    const next = await handlers.chooseAddress?.(
      choosing?.state as OrderState,
      pick('address:0'),
      tools,
    );
    expect(next?.state?.step).toBe('summary');
    expect(next?.state?.revision).toBe(2);

    tools.calls.length = 0;
    const result = await handlers.summary?.(next?.state as OrderState, pick(oldButton), tools);
    expect(result?.state).toEqual(next?.state);
    expect(result?.replies[0]).toEqual(text(msg.staleConfirmation));
    const reply = result?.replies[1];
    if (reply?.type !== 'buttons') throw new Error('expected buttons');
    expect(reply.buttons.map(b => b.id)).toEqual([
      'summary:confirm:2',
      'summary:fix',
      'summary:cancel',
    ]);
  });

  it('não cria venda quando recebe confirmação antiga', async () => {
    const stale = [
      'summary:confirm',
      'summary:confirm:',
      'summary:confirm:0',
      'summary:confirm:2',
      'summary:confirm:01',
      'summary:confirm:-1',
      'summary:confirm:1.5',
      'summary:confirm:1:2',
      'summary:confirm:abc',
      'summary:confirm:99999999999999999999',
    ];
    for (const id of stale) {
      const tools = createFakeTools();
      const result = await handlers.summary?.(base, pick(id), tools);
      expect(
        tools.calls.map(call => call.name),
        id,
      ).toEqual(['track']);
      expect(tools.calls[0].args[0], id).toEqual({
        name: 'summary_confirmation_rejected',
        reason: 'stale_revision',
      });
      expect(result?.saleId, id).toBeUndefined();
      expect(result?.state, id).toEqual(base);
      expect(result?.replies[0], id).toEqual(text(msg.staleConfirmation));
    }
  });

  it('estado antigo sem revisão não aceita botão e reexibe com a revisão 1', async () => {
    const { revision: _revision, ...legacy } = base;
    for (const id of ['summary:confirm', 'summary:confirm:1']) {
      const tools = createFakeTools();
      const result = await handlers.summary?.(legacy, pick(id), tools);
      expect(
        tools.calls.map(call => call.name),
        id,
      ).toEqual(['track']);
      expect(result?.state?.revision, id).toBe(1);
      expect(result?.replies[0], id).toEqual(text(msg.staleConfirmation));
    }
  });

  describe('ciclo no botão de confirmar', () => {
    const YESTERDAY = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
    const TODAY = '9f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f';
    const confirmButton = (result: Awaited<ReturnType<NonNullable<typeof asks.summary>>>) => {
      const reply = result.replies[0];
      if (reply?.type !== 'buttons') throw new Error('expected buttons');
      return reply.buttons[0].id;
    };

    it('confirmar com a revisão certa de outro ciclo não cria venda', async () => {
      const shownYesterday = await asks.summary?.(
        { ...base, cycleId: YESTERDAY },
        createFakeTools(),
      );
      if (!shownYesterday) throw new Error('expected summary');
      const oldButton = confirmButton(shownYesterday);
      const today: OrderState = { ...base, cycleId: TODAY };
      const { tools, sales, checkpoints } = recording();
      const result = await handlers.summary?.(today, pick(oldButton), tools);
      expect(sales).toEqual([]);
      expect(checkpoints).toEqual([]);
      expect(trackedEvents(tools)).toEqual([
        { name: 'summary_confirmation_rejected', reason: 'stale_revision' },
      ]);
      expect(result?.saleId).toBeUndefined();
      expect(result?.state).toEqual(today);
      expect(result?.replies[0]).toEqual(text(msg.staleConfirmation));
      const reply = result?.replies[1];
      if (reply?.type !== 'buttons') throw new Error('expected buttons');
      expect(reply.buttons.map(b => b.id)).toEqual([
        'summary:confirm:1:9f0c1d2e',
        'summary:fix',
        'summary:cancel',
      ]);
    });

    it('confirmar do ciclo atual continua criando a venda', async () => {
      const shown = await asks.summary?.({ ...base, cycleId: TODAY }, createFakeTools());
      if (!shown?.state) throw new Error('expected summary');
      expect(confirmButton(shown)).toBe('summary:confirm:1:9f0c1d2e');
      const { tools, sales } = recording();
      const result = await handlers.summary?.(shown.state, pick(confirmButton(shown)), tools);
      expect(result?.saleId).toBe(4521);
      expect(sales.map(sale => sale.order)).toEqual([order]);
    });

    it('botão sem a marca do ciclo atual não confirma', async () => {
      const today: OrderState = { ...base, cycleId: TODAY };
      for (const id of [
        'summary:confirm:1',
        'summary:confirm:1:',
        'summary:confirm:1:1b4e28ba',
        'summary:confirm:1:9f0c1d2e:1',
      ]) {
        const { tools, sales } = recording();
        const result = await handlers.summary?.(today, pick(id), tools);
        expect(sales, id).toEqual([]);
        expect(trackedEvents(tools), id).toEqual([
          { name: 'summary_confirmation_rejected', reason: 'stale_revision' },
        ]);
        expect(result?.saleId, id).toBeUndefined();
        expect(result?.replies[0], id).toEqual(text(msg.staleConfirmation));
      }
    });

    it('primeiro resumo do ciclo, antes de o estado ter o ciclo, já leva a marca', async () => {
      const shown = await asks.summary?.(base, createFakeTools({ cycleId: TODAY }));
      if (!shown?.state) throw new Error('expected summary');
      expect(confirmButton(shown)).toBe('summary:confirm:1:9f0c1d2e');
      const saved: OrderState = { ...shown.state, cycleId: TODAY };
      const tools = createFakeTools({ cycleId: TODAY });
      const result = await handlers.summary?.(saved, pick(confirmButton(shown)), tools);
      expect(result?.saleId).toBe(4521);
    });
  });

  it('corrigir incrementa a revisão e confirmar com o botão novo vende', async () => {
    const { tools, sales } = recording();
    const fixing = await handlers.summary?.(base, pick('summary:fix'), tools);
    const choosing = await handlers.chooseCorrection?.(
      fixing?.state as OrderState,
      pick('fix:address'),
      tools,
    );
    const next = await handlers.chooseAddress?.(
      choosing?.state as OrderState,
      pick('address:0'),
      tools,
    );
    expect(sales).toEqual([]);
    const done = await handlers.summary?.(
      next?.state as OrderState,
      pick('summary:confirm:2'),
      tools,
    );
    expect(done?.saleId).toBe(4521);
    expect(sales).toHaveLength(1);
  });

  describe('texto livre depois do resumo', () => {
    const typed = (body: string): FlowInput => ({
      phone: FAKE_PHONE,
      content: { type: 'text', text: body },
    });
    const reading = (partial: Partial<Interpretation>) =>
      createFakeTools({
        interpret: async () => ({ intent: 'order', confidence: 0.9, ...partial }),
      });
    const tracked = (tools: ReturnType<typeof createFakeTools>) =>
      tools.calls.filter(call => call.name === 'track').map(call => call.args[0]);

    it('reexibe o resumo quando o texto livre altera um campo do pedido', async () => {
      const tools = reading({ quantity: 2 });
      const result = await handlers.summary?.(base, typed('quero 2'), tools);
      expect(result?.state?.step).toBe('summary');
      expect(result?.state?.quantity).toBe(2);
      expect(result?.state?.revision).toBe(2);
      expect(result?.replies[0]).toEqual(text(msg.summaryUpdated));
      expect(result?.replies).toHaveLength(2);
      const reply = result?.replies[1];
      if (reply?.type !== 'buttons') throw new Error('expected buttons');
      expect(reply.buttons.map(b => b.id)).toEqual([
        'summary:confirm:2',
        'summary:fix',
        'summary:cancel',
      ]);
      expect(tracked(tools)).toEqual([{ name: 'summary_changed', fields: ['quantity'] }]);
    });

    it('incrementa a revisão uma vez só quando muda mais de um campo', async () => {
      const tools = reading({ quantity: 3, payment: 'MONEY' });
      const result = await handlers.summary?.(base, typed('3 no dinheiro'), tools);
      expect(result?.state?.revision).toBe(2);
      expect(tracked(tools)).toEqual([
        { name: 'summary_changed', fields: ['quantity', 'payment'] },
      ]);
    });

    it('botão da revisão anterior não vende depois da mudança por texto', async () => {
      const { tools, sales } = recording({
        interpret: async () => ({ intent: 'order', confidence: 0.9, quantity: 2 }),
      });
      const changed = await handlers.summary?.(base, typed('quero 2'), tools);
      const result = await handlers.summary?.(changed?.state as OrderState, pick(CONFIRM), tools);
      expect(sales).toEqual([]);
      expect(result?.saleId).toBeUndefined();
      expect(result?.replies[0]).toEqual(text(msg.staleConfirmation));
    });

    it('texto que repete o mesmo valor não incrementa a revisão', async () => {
      for (const partial of [{ quantity: 1 }, { payment: 'PIX' }]) {
        const tools = reading(partial);
        const result = await handlers.summary?.(base, typed('igual'), tools);
        expect(result?.state?.revision).toBe(1);
        expect(result?.replies[0]).not.toEqual(text(msg.summaryUpdated));
        expect(tracked(tools)).toEqual([]);
      }
    });

    it('texto que repete dinheiro com troco mantém o troco e a cotação', async () => {
      const state: OrderState = { ...base, revision: 3, payment: money, changeFor: 150 };
      const tools = reading({ payment: 'MONEY' });
      const result = await handlers.summary?.(state, typed('vou pagar no dinheiro'), tools);
      expect(result?.state).toMatchObject({
        step: 'summary',
        revision: 3,
        changeFor: 150,
        quote: base.quote,
      });
      expect(callNames(tools.calls)).not.toContain('quote');
      expect(tracked(tools)).toEqual([]);
    });

    it('texto que repete a quantidade mantém a cotação', async () => {
      const tools = createFakeTools({
        interpret: async () => ({ intent: 'order', confidence: 0.9, quantity: 1 }),
        quote: async () => ({ unitPrice: 120, total: 120 }),
      });
      const result = await handlers.summary?.(base, typed('é 1 mesmo'), tools);
      expect(result?.state).toMatchObject({ step: 'summary', revision: 1, quote: base.quote });
      expect(tracked(tools)).toEqual([]);
    });

    it('botão anterior só vende o troco do resumo em que foi tocado', async () => {
      const state: OrderState = { ...base, revision: 3, payment: money, changeFor: 150 };
      const sales: SaleOrder[] = [];
      const tools = createFakeTools({
        interpret: async () => ({ intent: 'order', confidence: 0.9, payment: 'MONEY' }),
        createSale: async sale => {
          sales.push(sale);
          return 4521;
        },
      });
      const answer = async (current: OrderState, input: FlowInput) => {
        const handle = handlers[current.step];
        if (!handle) throw new Error(`sem handler para ${current.step}`);
        const result = await handle(current, input, tools);
        if (!result.state) throw new Error('estado encerrado antes da hora');
        return result.state;
      };
      let current = await answer(state, typed('vou pagar no dinheiro'));
      current = await answer(current, pick('change:yes'));
      current = await answer(current, typed('200'));
      await handlers.summary?.(current, pick('summary:confirm:3'), tools);
      expect(sales.map(sale => sale.observation)).toEqual(['Troco para R$ 150,00']);
    });

    it('texto irrelevante não incrementa a revisão nem altera o pedido', async () => {
      const tools = reading({ intent: 'other' });
      const result = await handlers.summary?.(base, typed('bom dia, tudo bem?'), tools);
      expect(result?.state).toEqual(base);
      expect(tracked(tools)).toEqual([{ name: 'not_understood', step: 'summary' }]);
    });

    it('mudança que leva a outra pergunta sobe a revisão sem o aviso de resumo', async () => {
      const tools = reading({ products: ['Botijão P45'] });
      const result = await handlers.summary?.(base, typed('quero o P45'), tools);
      expect(result?.state?.step).toBe('chooseQuantity');
      expect(result?.state?.revision).toBe(2);
      expect(result?.replies).not.toContainEqual(text(msg.summaryUpdated));
    });
  });

  it('resumo inclui o troco quando há', () => {
    const body = msg.summary({ ...base, payment: money, changeFor: 250 });
    expect(body).toContain('Dinheiro (troco para R$ 250,00)');
  });

  describe.each([
    [
      'venda simulada com aviso de MVP',
      { demo: true, mvpNotice: true },
      'Pedido de demonstração nº 4521. Total: R$ 110,00.\nEste é um ambiente de demonstração do MVP da RevGás. O pedido é só um teste: nada é registrado, entregue ou cobrado.',
    ],
    [
      'venda simulada sem aviso de MVP (continua avisando que é demonstração)',
      { demo: true, mvpNotice: false },
      'Pedido de demonstração nº 4521. Total: R$ 110,00.\nEste é um ambiente de demonstração do MVP da RevGás. O pedido é só um teste: nada é registrado, entregue ou cobrado.',
    ],
    [
      'live com aviso de MVP',
      { demo: false, mvpNotice: true },
      'Pedido nº 4521 registrado na revenda. Total: R$ 110,00.\nEste é um ambiente de testes do MVP da RevGás. O pedido fica registrado no sistema da RevGás para validação, mas nenhuma entrega será feita e nada será cobrado.',
    ],
    [
      'live sem aviso de MVP',
      { demo: false, mvpNotice: false },
      'Pedido nº 4521 registrado na revenda. Total: R$ 110,00.\nO pagamento é feito na entrega. Se precisar de algo, é só chamar.',
    ],
  ])('confirmação da venda: %s', (_name, flags, expected) => {
    it('mostra o texto certo e o id devolvido pelo ERP', async () => {
      const tools = createFakeTools(flags);
      const result = await handlers.summary?.(base, pick(CONFIRM), tools);
      expect(result).toEqual({ state: null, replies: [text(expected)], saleId: 4521 });
    });
  });

  it('o resumo lembra que o pagamento é feito na entrega', () => {
    expect(msg.summary(base)).toMatch(/\nO pagamento é feito na entrega\.$/);
  });

  it('confirmar salva o checkpoint antes de criar a venda e encerra', async () => {
    const { tools, sales, checkpoints, quoteOptions } = recording();
    const result = await handlers.summary?.(base, pick(CONFIRM), tools);
    expect(result).toEqual({
      state: null,
      replies: [text(`${msg.saleCreated(4521, 110)}\n${msg.saleClosing}`)],
      saleId: 4521,
    });
    expect(msg.saleCreated(4521, 110)).toBe(
      'Pedido nº 4521 registrado na revenda. Total: R$ 110,00.',
    );
    expect(quoteOptions).toEqual([{ live: true }]);
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0]).toMatchObject({
      step: 'creatingSale',
      saleAttemptAt: FAKE_NOW.toISOString(),
    });
    expect(sales).toEqual([{ order, checkpointsBefore: 1 }]);
  });

  it('mesmo preço no confirmar cria a venda', async () => {
    const tools = createFakeTools({ quote: async () => ({ unitPrice: 110, total: 110 }) });
    const result = await handlers.summary?.(base, pick(CONFIRM), tools);
    expect(result?.saleId).toBe(4521);
    expect(callNames(tools.calls)).toEqual(['checkpoint', 'createSale']);
  });

  describe('recotação ao confirmar', () => {
    const changed = { unitPrice: 120, total: 120 };

    it('preço diferente no confirmar reexibe o resumo sem criar venda', async () => {
      const tools = createFakeTools({ quote: async () => changed });
      const result = await handlers.summary?.(base, pick(CONFIRM), tools);
      expect(callNames(tools.calls)).toEqual([]);
      expect(result?.saleId).toBeUndefined();
      expect(result?.state).toMatchObject({ step: 'summary', quote: changed, revision: 2 });
      expect(result?.replies[0]).toEqual(text(msg.priceChanged));
      const reply = result?.replies[1];
      if (reply?.type !== 'buttons') throw new Error('expected buttons');
      expect(reply.body).toBe(msg.summary({ ...base, quote: changed }));
      expect(reply.buttons.map(b => b.id)).toEqual([
        'summary:confirm:2',
        'summary:fix',
        'summary:cancel',
      ]);
    });

    it('preço diferente em dinheiro descarta o troco e pergunta de novo', async () => {
      const tools = createFakeTools({ quote: async () => changed });
      const state: OrderState = { ...base, payment: money, changeFor: 150 };
      const result = await handlers.summary?.(state, pick(CONFIRM), tools);
      expect(callNames(tools.calls)).toEqual([]);
      expect(result?.state?.step).toBe('askNeedsChange');
      expect(result?.state?.changeFor).toBeUndefined();
      expect(result?.replies[0]).toEqual(text(msg.priceChanged));
    });

    it('só o preço unitário diferente também reexibe o resumo', async () => {
      const tools = createFakeTools({ quote: async () => ({ unitPrice: 100, total: 110 }) });
      const result = await handlers.summary?.(base, pick(CONFIRM), tools);
      expect(callNames(tools.calls)).toEqual([]);
      expect(result?.replies[0]).toEqual(text(msg.priceChanged));
    });

    it('cotação nula invalida o pagamento e não cria venda', async () => {
      const tools = createFakeTools({ quote: async () => null });
      const state: OrderState = { ...base, payment: money, changeFor: 150 };
      const result = await handlers.summary?.(state, pick(CONFIRM), tools);
      expect(callNames(tools.calls)).not.toContain('createSale');
      expect(callNames(tools.calls)).not.toContain('checkpoint');
      expect(result?.state?.step).toBe('choosePayment');
      expect(result?.state?.payment).toBeUndefined();
      expect(result?.state?.quote).toBeUndefined();
      expect(result?.state?.changeFor).toBeUndefined();
      expect(result?.replies[0]).toEqual(text(msg.noPriceForPayment));
    });

    it('erro na cotação mantém o estado anterior e não cria venda', async () => {
      const tools = createFakeTools({
        quote: async () => {
          throw new Error('erp fora');
        },
      });
      const onToolError = vi.fn();
      const result = await runFlow(base, pick(CONFIRM), tools, onToolError);
      expect(onToolError).toHaveBeenCalledOnce();
      expect(result.state).toEqual(base);
      expect(callNames(tools.calls)).toEqual([]);
    });
  });

  it('não usa IA para ação de botão de confirmação', async () => {
    const interpret = vi.fn(async (): Promise<Interpretation | null> => {
      throw new Error('provedor indisponível');
    });
    const tools = createFakeTools({ interpret });
    const result = await handlers.summary?.(base, pick(CONFIRM), tools);
    expect(result?.saleId).toBe(4521);
    expect(tools.calls.map(call => call.name)).toEqual(['quote', 'checkpoint', 'createSale']);
    expect(interpret).not.toHaveBeenCalled();
  });

  it('dinheiro com troco vira observação', async () => {
    const tools = createFakeTools();
    const state = { ...base, payment: money, changeFor: 250 };
    await handlers.summary?.(state, pick(CONFIRM), tools);
    expect(tools.calls[2].args[0]).toMatchObject({
      paymentType: 'MONEY',
      observation: 'Troco para R$ 250,00',
    });
  });

  it('sem troco não há observação', async () => {
    const tools = createFakeTools();
    await handlers.summary?.({ ...base, payment: money, changeFor: null }, pick(CONFIRM), tools);
    expect(tools.calls[1].args[0]).not.toHaveProperty('observation');
  });

  it('banco fora volta ao resumo e avisa a instabilidade', async () => {
    const createSale = vi.fn(async () => {
      throw new ToolError(new SaleAttemptStoreError('fora'));
    });
    const tools = createFakeTools({ createSale });
    const result = await handlers.summary?.(base, pick(CONFIRM), tools);
    expect(result).toEqual({
      state: { ...base, step: 'summary' },
      replies: [text(msg.saleStoreUnavailable)],
    });
    expect(createSale).toHaveBeenCalledOnce();
    expect(callNames(tools.calls)).toEqual(['quote', 'checkpoint']);
  });

  it('confirmação repetida do ciclo devolve o número sem criar outra venda', async () => {
    const createSale = vi.fn(async () => {
      throw new ToolError(new SaleAlreadyRegisteredError(777));
    });
    const tools = createFakeTools({ createSale });
    const result = await handlers.summary?.(base, pick(CONFIRM), tools);
    expect(result).toEqual({
      state: null,
      replies: [text(`${msg.saleCreated(777, 110)}\n${msg.saleClosing}`)],
      saleId: 777,
    });
    expect(createSale).toHaveBeenCalledOnce();
    expect(callNames(tools.calls)).not.toContain('findRecentSale');
    expect(callNames(tools.calls)).not.toContain('requestHandoff');
  });

  it('resultado incerto chama atendente e não oferece tentar de novo', async () => {
    const createSale = vi.fn(async () => {
      throw new ToolError(new SaleUncertainError('pendente'));
    });
    const tools = createFakeTools({ createSale });
    const result = await handlers.summary?.(base, pick(CONFIRM), tools);
    expect(result?.state).toMatchObject({
      step: 'creatingSale',
      saleAttemptAt: FAKE_NOW.toISOString(),
    });
    expect(result?.replies).toEqual([text(msg.saleUncertain)]);
    expectNoRetryButton(result?.replies ?? []);
    expectUncertainHandoff(tools.calls);
    expect(createSale).toHaveBeenCalledOnce();
    expect(callNames(tools.calls)).not.toContain('findRecentSale');
  });

  it('incerteza com falha do handoff mantém o pedido em creatingSale e não libera nova venda', async () => {
    let status: SaleAttemptStatus | null = null;
    const createSale = vi.fn(async () => {
      status = 'uncertain';
      throw new ToolError(new SaleUncertainError('pendente'));
    });
    const tools = createFakeTools({
      createSale,
      saleAttemptStatus: async () => status,
      requestHandoff: async () => {
        throw new ToolError(new Error('redis fora'));
      },
    });
    const result = await handlers.summary?.(base, pick(CONFIRM), tools);
    expect(result?.state?.step).toBe('creatingSale');
    expect(result?.replies).toEqual([
      text(msg.saleUncertainNoAgent),
      text(msg.talkToStore(tools.storePhone)),
    ]);
    const again = await handlers.creatingSale?.(result?.state as OrderState, pick(CONFIRM), tools);
    expect(again?.state?.step).toBe('creatingSale');
    expect(again?.replies).toEqual(result?.replies);
    expect(createSale).toHaveBeenCalledOnce();
  });

  it('429 no POST chama atendente e não oferece tentar de novo', async () => {
    let status: SaleAttemptStatus | null = null;
    const createSale = vi.fn(async () => {
      status = 'uncertain';
      throw new ToolError(new RevgasUnavailableError('Muitas requisições', 429));
    });
    const tools = createFakeTools({ createSale, saleAttemptStatus: async () => status });
    const result = await handlers.summary?.(base, pick(CONFIRM), tools);
    expect(result?.state?.step).toBe('creatingSale');
    expect(result?.replies).toEqual([text(msg.saleUncertain)]);
    expectNoRetryButton(result?.replies ?? []);
    expectUncertainHandoff(tools.calls);
    const again = await handlers.creatingSale?.(
      result?.state as OrderState,
      pick('retry:sale'),
      tools,
    );
    expect(again?.replies).toEqual([text(msg.saleUncertain)]);
    expect(createSale).toHaveBeenCalledOnce();
    expect(callNames(tools.calls)).not.toContain('findRecentSale');
  });

  it('falha definitiva marca failed e mantém tentar de novo', async () => {
    let status: SaleAttemptStatus | null = null;
    let attempts = 0;
    const tools = createFakeTools({
      createSale: async () => {
        attempts += 1;
        if (attempts > 1) return 4521;
        status = 'failed';
        throw new ToolError(new RevgasUnauthorizedError('Chave inválida'));
      },
      saleAttemptStatus: async () => status,
    });
    const result = await handlers.summary?.(base, pick(CONFIRM), tools);
    expect(result?.state).toMatchObject({
      step: 'saleFailed',
      saleAttemptAt: FAKE_NOW.toISOString(),
    });
    const reply = result?.replies[0];
    if (reply?.type !== 'buttons') throw new Error('expected buttons');
    expect(reply.body).toBe(msg.saleFailed);
    expect(reply.buttons.map(b => b.id)).toEqual(['retry:sale', 'handoff:request']);
    expect(handoffRequests(tools.calls)).toEqual([]);
    const retried = await handlers.saleFailed?.(
      result?.state as OrderState,
      pick('retry:sale'),
      tools,
    );
    expect(retried).toEqual({
      state: null,
      replies: [text(`${msg.saleCreated(4521, 110)}\n${msg.saleClosing}`)],
      saleId: 4521,
    });
    expect(attempts).toBe(2);
  });

  it('encaminha rejeição do ERP com motivo próprio', async () => {
    const tools = createFakeTools({
      createSale: async () => {
        throw new ToolError(new SaleRejectedError('invalid'));
      },
    });
    const result = await handlers.summary?.(base, pick(CONFIRM), tools);
    expect(result).toEqual({
      state: null,
      replies: [text(msg.saleRejected), text(msg.handoffQueued)],
    });
    expect(result?.saleId).toBeUndefined();
    expectNoRetryButton(result?.replies ?? []);
    const [request, ...others] = handoffRequests(tools.calls);
    expect(others).toEqual([]);
    expect(request).toMatchObject({ phone: FAKE_PHONE, reason: 'sale_rejected' });
    const note = handoffNote(request.reason, request.summary);
    expect(note).toContain('nenhuma venda registrada');
    expect(note).not.toContain('Pedido nº');

    const offline = createFakeTools({
      saleAttemptStatus: async () => 'rejected',
      requestHandoff: async () => ({ status: 'unavailable', open: true, nextOpening: null }),
    });
    const creating: OrderState = {
      ...base,
      step: 'creatingSale',
      saleAttemptAt: FAKE_NOW.toISOString(),
    };
    const later = await handlers.creatingSale?.(creating, pick('x:y'), offline);
    expect(later).toEqual({
      state: null,
      replies: [text(msg.saleRejected), text('Fale com a revenda: 86999990000.')],
    });
    expect(callNames(offline.calls)).not.toContain('createSale');
  });

  it('CEN-FLOW-02: venda recusada sem telefone da loja nem atendente responde neutro', async () => {
    const offline = createFakeTools({
      saleAttemptStatus: async () => 'rejected',
      requestHandoff: async () => ({ status: 'unavailable', open: true, nextOpening: null }),
      storePhone: undefined,
    });
    const creating: OrderState = {
      ...base,
      step: 'creatingSale',
      saleAttemptAt: FAKE_NOW.toISOString(),
    };
    const result = await handlers.creatingSale?.(creating, pick('x:y'), offline);
    expect(result).toEqual({
      state: null,
      replies: [text(msg.saleRejected), text('Fale direto com a revenda.')],
    });
    expect(JSON.stringify(result?.replies)).not.toMatch(/undefined|null|\d|fila/);
    expect(callNames(offline.calls)).not.toContain('createSale');
  });

  it('erro que não é de ferramenta não é escondido', async () => {
    const tools = createFakeTools({
      createSale: async () => {
        throw new TypeError('bug');
      },
    });
    await expect(handlers.summary?.(base, pick(CONFIRM), tools)).rejects.toThrow('bug');
  });

  it('corrigir abre as opções de correção', async () => {
    const result = await handlers.summary?.(base, pick('summary:fix'), createFakeTools());
    const reply = result?.replies[0];
    if (reply?.type !== 'buttons') throw new Error('expected buttons');
    expect(result?.state?.step).toBe('chooseCorrection');
    expect(reply.buttons.map(b => b.id)).toEqual(['fix:product', 'fix:address', 'fix:payment']);
  });

  it('entrada inesperada repete o resumo sem criar venda', async () => {
    const tools = createFakeTools();
    const result = await handlers.summary?.(
      base,
      { phone: FAKE_PHONE, content: { type: 'choice', id: 'x:y', title: 'x' } },
      tools,
    );
    expect(result?.state?.step).toBe('summary');
    expect(tools.calls.map(call => call.name)).not.toContain('createSale');
  });
});

describe('mensagens de resultado', () => {
  it('mensagens distinguem registro, instabilidade e resultado incerto', () => {
    expect(msg.saleCreated(4521, 110)).not.toContain('separando');
    expect(msg.saleStoreUnavailable).toBe(
      'Estou com instabilidade para registrar pedidos agora. Seu pedido não foi enviado. Tente confirmar de novo em alguns minutos.',
    );
    expect(msg.saleUncertain).toBe(
      'Não consegui confirmar se seu pedido foi registrado. Para não duplicar, não vou enviar de novo. Chamei um atendente para conferir com a revenda.',
    );
    expect(msg.saleUncertain).not.toContain('Nada foi cobrado');
    expect(msg.priceChanged).toBe(
      'O preço mudou desde o resumo. Confira os valores atualizados antes de confirmar.',
    );
    expect(msg.cancelNeedsAgent).toBe(
      'Não tenho pedido em andamento aqui. Se você quer cancelar um pedido já feito, um atendente resolve isso.',
    );
  });
});

describe('chooseCorrection', () => {
  const state: OrderState = { ...base, step: 'chooseCorrection', changeFor: null };

  it('produto limpa produto, quantidade e cotação e pergunta o produto', async () => {
    const result = await handlers.chooseCorrection?.(state, pick('fix:product'), createFakeTools());
    expect(result?.state?.step).toBe('chooseProduct');
    expect(result?.state?.product).toBeUndefined();
    expect(result?.state?.quantity).toBeUndefined();
    expect(result?.state?.quote).toBeUndefined();
    expect(result?.state?.payment).toEqual(pix);
  });

  it('quantidade limpa só quantidade e cotação e pergunta a quantidade', async () => {
    const result = await handlers.chooseCorrection?.(
      { ...state, quantity: 1, quote: { unitPrice: 110, total: 110 } },
      pick('fix:quantity'),
      createFakeTools(),
    );
    expect(result?.state?.step).toBe('chooseQuantity');
    expect(result?.state?.quantity).toBeUndefined();
    expect(result?.state?.quote).toBeUndefined();
    expect(result?.state?.product).toEqual(state.product);
    expect(result?.state?.address).toEqual(state.address);
    expect(result?.state?.payment).toEqual(pix);
    expect(result?.state?.revision).toBe(2);
  });

  it.each(['quantidade', 'a quantidade'])(
    '"%s" digitado leva à pergunta de quantidade',
    async raw => {
      const result = await handlers.chooseCorrection?.(
        { ...state, quantity: 1 },
        { phone: FAKE_PHONE, content: { type: 'text', text: raw } },
        createFakeTools(),
      );
      expect(result?.state?.step).toBe('chooseQuantity');
      expect(result?.state?.product).toEqual(state.product);
    },
  );

  it('nova quantidade volta ao resumo sem repetir produto, endereço ou pagamento', async () => {
    const tools = createFakeTools({
      quote: async (_c, _p, _t, quantity) => ({ unitPrice: 110, total: 110 * quantity }),
    });
    const asked = await handlers.chooseCorrection?.(
      { ...state, quantity: 1, quote: { unitPrice: 110, total: 110 } },
      pick('fix:quantity'),
      tools,
    );
    const back = await handlers.chooseQuantity?.(asked?.state as OrderState, pick('qty:2'), tools);
    expect(back?.state?.step).toBe('summary');
    expect(back?.state?.quantity).toBe(2);
    expect(back?.state?.quote?.total).toBe(220);
  });

  it('quantidade acima do estoque continua barrada', async () => {
    const tools = createFakeTools();
    const asked = await handlers.chooseCorrection?.(
      { ...state, product: { id: 1, name: 'Botijão P13', stock: 3 }, quantity: 1 },
      pick('fix:quantity'),
      tools,
    );
    const over = await handlers.askQuantity?.(
      { ...(asked?.state as OrderState), step: 'askQuantity' },
      { phone: FAKE_PHONE, content: { type: 'text', text: '5' } },
      tools,
    );
    expect(over?.state?.step).toBe('chooseQuantity');
    expect(over?.state?.quantity).toBeUndefined();
  });

  it('troco é perguntado de novo quando a nova quantidade passa do troco informado', async () => {
    const tools = createFakeTools({
      quote: async (_c, _p, _t, quantity) => ({ unitPrice: 220, total: 220 * quantity }),
    });
    const asked = await handlers.chooseCorrection?.(
      {
        ...state,
        payment: money,
        quantity: 1,
        quote: { unitPrice: 220, total: 220 },
        changeFor: 250,
      },
      pick('fix:quantity'),
      tools,
    );
    const back = await handlers.chooseQuantity?.(asked?.state as OrderState, pick('qty:2'), tools);
    expect(back?.state?.quote?.total).toBe(440);
    expect(back?.state?.step).toBe('askNeedsChange');
  });

  it('endereço limpa o endereço e pergunta de novo', async () => {
    const result = await handlers.chooseCorrection?.(state, pick('fix:address'), createFakeTools());
    expect(result?.state?.step).toBe('chooseAddress');
    expect(result?.state?.address).toBeUndefined();
    expect(result?.state?.product).toEqual(state.product);
  });

  it('pagamento limpa forma, cotação e troco e pergunta o pagamento', async () => {
    const result = await handlers.chooseCorrection?.(
      { ...state, payment: money, changeFor: 250 },
      pick('fix:payment'),
      createFakeTools(),
    );
    expect(result?.state?.step).toBe('choosePayment');
    expect(result?.state?.payment).toBeUndefined();
    expect(result?.state?.quote).toBeUndefined();
    expect(result?.state?.changeFor).toBeUndefined();
  });

  it('entrada inesperada repete as opções', async () => {
    const result = await handlers.chooseCorrection?.(state, pick('x:y'), createFakeTools());
    expect(result?.state?.step).toBe('chooseCorrection');
    expect(result?.state?.revision).toBe(1);
  });

  it('total 220, troco 250, produto corrigido para quantidade 2 (total 440) volta a perguntar o troco', async () => {
    const tools = createFakeTools({
      quote: async (_customer, _productId, _type, quantity) => ({
        unitPrice: 220,
        total: 220 * quantity,
      }),
    });
    const start: OrderState = {
      ...state,
      payment: money,
      quantity: 1,
      quote: { unitPrice: 220, total: 220 },
      changeFor: 250,
      productOptions: [{ id: 1, name: 'Botijão P13' }],
    };
    const cleared = await handlers.chooseCorrection?.(start, pick('fix:product'), tools);
    expect(cleared?.state?.step).toBe('chooseProduct');
    const afterProduct = await handlers.chooseProduct?.(
      cleared?.state as OrderState,
      pick('product:1'),
      tools,
    );
    expect(afterProduct?.state?.step).toBe('chooseQuantity');
    const afterQuantity = await handlers.chooseQuantity?.(
      afterProduct?.state as OrderState,
      pick('qty:2'),
      tools,
    );
    expect(afterQuantity?.state?.quote?.total).toBe(440);
    expect(afterQuantity?.state?.step).toBe('askNeedsChange');
  });
});

describe('creatingSale', () => {
  const state: OrderState = {
    ...base,
    step: 'creatingSale',
    saleAttemptAt: '2026-10-21T15:00:00Z',
  };

  const pending = async () => 'pending' as const;

  it('tentativa pendente com 60 s ou mais vira incerta e chama atendente', async () => {
    const stale = { ...state, saleAttemptAt: new Date(FAKE_NOW.getTime() - 60_000).toISOString() };
    const tools = createFakeTools({ saleAttemptStatus: pending });
    const result = await handlers.creatingSale?.(stale, pick('x:y'), tools);
    expect(result).toEqual({ state: stale, replies: [text(msg.saleUncertain)] });
    expectNoRetryButton(result?.replies ?? []);
    expectUncertainHandoff(tools.calls);
    expect(callNames(tools.calls)).not.toContain('createSale');
    expect(callNames(tools.calls)).not.toContain('findRecentSale');
  });

  it('pending com 60 s ou mais grava uncertain stale antes de abrir o handoff', async () => {
    const stale = { ...state, saleAttemptAt: new Date(FAKE_NOW.getTime() - 61_000).toISOString() };
    const tools = createFakeTools({ saleAttemptStatus: pending });
    const result = await handlers.creatingSale?.(stale, pick('x:y'), tools);
    expect(result).toEqual({ state: stale, replies: [text(msg.saleUncertain)] });
    expect(callNames(tools.calls)).toEqual(['markAttemptStale', 'requestHandoff']);
    expectUncertainHandoff(tools.calls);
  });

  it('pending recente continua respondendo saleInProgress sem gravar', async () => {
    const fresh = { ...state, saleAttemptAt: new Date(FAKE_NOW.getTime() - 59_000).toISOString() };
    const tools = createFakeTools({ saleAttemptStatus: pending });
    const result = await handlers.creatingSale?.(fresh, pick('x:y'), tools);
    expect(result).toEqual({ state: fresh, replies: [text(msg.saleInProgress)] });
    expect(tools.calls).toEqual([]);
  });

  it('tentativa incerta repete o aviso sem criar venda', async () => {
    const tools = createFakeTools({
      saleAttemptStatus: async () => 'uncertain',
      requestHandoff: async request => {
        tools.calls.push({ name: 'requestHandoff', args: [request] });
        return { status: 'alreadyQueued', open: true, nextOpening: null };
      },
    });
    const result = await handlers.creatingSale?.(state, pick('summary:confirm'), tools);
    expect(result).toEqual({ state, replies: [text(msg.saleUncertain)] });
    expectUncertainHandoff(tools.calls);
    expect(callNames(tools.calls)).toEqual(['requestHandoff']);
  });

  it('incerto sem atendente disponível ou fora do horário avisa como falar com a revenda', async () => {
    const unavailable = createFakeTools({
      saleAttemptStatus: async () => 'uncertain',
      requestHandoff: async () => ({ status: 'unavailable', open: true, nextOpening: null }),
    });
    const noAgent = await handlers.creatingSale?.(state, pick('x:y'), unavailable);
    expect(noAgent).toEqual({
      state,
      replies: [text(msg.saleUncertainNoAgent), text('Fale com a revenda: 86999990000.')],
    });
    expect(msg.saleUncertainNoAgent).not.toContain('atendente');

    const closed = createFakeTools({
      saleAttemptStatus: async () => 'uncertain',
      requestHandoff: async () => ({ status: 'queued', open: false, nextOpening: null }),
    });
    const result = await handlers.creatingSale?.(state, pick('x:y'), closed);
    expect(result).toEqual({
      state,
      replies: [text(msg.saleUncertain), text(msg.handoffClosed(null))],
    });
  });

  it('leitura do estado com falha bloqueia a venda e chama atendente', async () => {
    const tools = createFakeTools({
      saleAttemptStatus: async () => {
        throw new ToolError(new Error('banco fora'));
      },
    });
    const result = await handlers.creatingSale?.(state, pick('x:y'), tools);
    expect(result).toEqual({ state, replies: [text(msg.saleUncertain)] });
    expectUncertainHandoff(tools.calls);
    expect(callNames(tools.calls)).not.toContain('createSale');
  });

  it('tentativa registrada no ciclo devolve o número e encerra', async () => {
    const tools = createFakeTools({
      saleAttemptStatus: async () => 'registered',
      createSale: async () => {
        throw new ToolError(new SaleAlreadyRegisteredError(777));
      },
    });
    const result = await handlers.creatingSale?.(state, pick('x:y'), tools);
    expect(result).toEqual({
      state: null,
      replies: [text(`${msg.saleCreated(777, 110)}\n${msg.saleClosing}`)],
      saleId: 777,
    });
    expect(callNames(tools.calls)).not.toContain('requestHandoff');
  });

  it.each(['failed', null] as const)(
    'tentativa %s volta a saleFailed com tentar de novo',
    async status => {
      const saleAttemptStatus = vi.fn(async () => status);
      const tools = createFakeTools({ saleAttemptStatus });
      const result = await handlers.creatingSale?.(state, pick('x:y'), tools);
      expect(result?.state?.step).toBe('saleFailed');
      const reply = result?.replies[0];
      if (reply?.type !== 'buttons') throw new Error('expected buttons');
      expect(reply.buttons.map(b => b.id)).toEqual(['retry:sale', 'handoff:request']);
      expect(saleAttemptStatus).toHaveBeenCalledOnce();
      expect(tools.calls).toEqual([]);
    },
  );

  it('tentativa com menos de 60 s continua em andamento', async () => {
    const fresh = { ...state, saleAttemptAt: new Date(FAKE_NOW.getTime() - 59_000).toISOString() };
    const result = await handlers.creatingSale?.(
      fresh,
      pick('x:y'),
      createFakeTools({ saleAttemptStatus: pending }),
    );
    expect(result).toEqual({ state: fresh, replies: [text(msg.saleInProgress)] });
  });

  it('qualquer entrada responde que está em andamento e não cria venda', async () => {
    const saleAttemptStatus = vi.fn(pending);
    const tools = createFakeTools({ saleAttemptStatus });
    const confirm = await handlers.creatingSale?.(state, pick(CONFIRM), tools);
    const retry = await handlers.creatingSale?.(state, pick('retry:sale'), tools);
    expect(confirm).toEqual({ state, replies: [text(msg.saleInProgress)] });
    expect(retry).toEqual({ state, replies: [text(msg.saleInProgress)] });
    expect(saleAttemptStatus).toHaveBeenCalledTimes(2);
    expect(tools.calls).toEqual([]);
  });
});

describe('saleFailed', () => {
  const state: OrderState = {
    ...base,
    step: 'saleFailed',
    saleAttemptAt: '2026-10-21T15:00:00.000Z',
  };

  it('tentar de novo acha a venda recente e encerra sem criar outra', async () => {
    const tools = createFakeTools({ findRecentSale: async () => 777 });
    const result = await handlers.saleFailed?.(state, pick('retry:sale'), tools);
    expect(result).toEqual({
      state: null,
      replies: [text(`${msg.saleCreated(777, 110)}\n${msg.saleClosing}`)],
      saleId: 777,
    });
    expect(tools.calls.map(c => c.name)).not.toContain('createSale');
  });

  describe('tentar de novo digitado', () => {
    const typedRetry = (raw: string): FlowInput => ({
      phone: FAKE_PHONE,
      content: { type: 'text', text: raw },
    });

    it.each(['sim', 'Sim', 'tenta de novo', 'tentar de novo', 'pode tentar', 'tenta', 'pode'])(
      '"%s" faz o mesmo que o botão e cria a venda uma vez',
      async raw => {
        const tools = createFakeTools({
          saleAttemptStatus: async () => 'failed',
          quote: async () => ({ unitPrice: 110, total: 110 }),
        });
        const result = await handlers.saleFailed?.(state, typedRetry(raw), tools);
        expect(result?.saleId).toBe(4521);
        expect(callNames(tools.calls)).toEqual(['findRecentSale', 'checkpoint', 'createSale']);
      },
    );

    it('"sim" com venda recente já registrada não cria outra', async () => {
      const tools = createFakeTools({ findRecentSale: async () => 777 });
      const result = await handlers.saleFailed?.(state, typedRetry('sim'), tools);
      expect(result?.saleId).toBe(777);
      expect(callNames(tools.calls)).not.toContain('createSale');
    });

    it('"sim" com tentativa pendente ou incerta não cria venda', async () => {
      const pending = createFakeTools({ saleAttemptStatus: async () => 'pending' });
      await handlers.saleFailed?.(
        { ...state, saleAttemptAt: new Date().toISOString() },
        typedRetry('sim'),
        pending,
      );
      const uncertain = createFakeTools({ saleAttemptStatus: async () => 'uncertain' });
      await handlers.saleFailed?.(state, typedRetry('sim'), uncertain);
      expect(callNames(pending.calls)).not.toContain('createSale');
      expect(callNames(uncertain.calls)).not.toContain('createSale');
    });

    it.each(['não', 'não tenta', 'oi'])('"%s" não cria venda', async raw => {
      const tools = createFakeTools();
      const result = await handlers.saleFailed?.(state, typedRetry(raw), tools);
      expect(result?.state?.step).toBe('saleFailed');
      expect(tools.calls).toEqual([]);
    });
  });

  it('erro ao consultar venda recente mantém saleFailed e não cria venda', async () => {
    const findRecentSale = vi.fn(async () => {
      throw new Error('fora');
    });
    const createSale = vi.fn(async () => 4521);
    const tools = createFakeTools({
      findRecentSale,
      createSale,
    });
    const result = await runFlow(state, pick('retry:sale'), tools);
    expect(result?.state).toEqual(state);
    expect(findRecentSale).toHaveBeenCalledOnce();
    expect(createSale).not.toHaveBeenCalled();
  });

  it('consulta a venda desde o momento da tentativa', async () => {
    const seen: unknown[] = [];
    const tools = createFakeTools({
      findRecentSale: async (order, since) => {
        seen.push(order, since);
        return null;
      },
    });
    await handlers.saleFailed?.(state, pick('retry:sale'), tools);
    expect(seen[0]).toEqual(order);
    expect(seen[1]).toEqual(new Date('2026-10-21T15:00:00.000Z'));
  });

  it('sem venda recente, salva novo checkpoint e cria a venda', async () => {
    const saleAttemptStatus = vi.fn(async () => 'failed' as const);
    const tools = createFakeTools({ saleAttemptStatus });
    const result = await handlers.saleFailed?.(state, pick('retry:sale'), tools);
    expect(result).toEqual({
      state: null,
      replies: [text(`${msg.saleCreated(4521, 110)}\n${msg.saleClosing}`)],
      saleId: 4521,
    });
    expect(saleAttemptStatus).toHaveBeenCalledOnce();
    expect(tools.calls.map(c => c.name)).toEqual([
      'findRecentSale',
      'quote',
      'checkpoint',
      'createSale',
    ]);
    expect(tools.calls[2].args[0]).toMatchObject({
      step: 'creatingSale',
      saleAttemptAt: state.saleAttemptAt,
    });
  });

  it('tentar de novo com preço mudado mostra o novo resumo sem criar venda', async () => {
    const changed = { unitPrice: 120, total: 120 };
    const tools = createFakeTools({
      saleAttemptStatus: async () => 'failed',
      quote: async () => changed,
    });
    const result = await handlers.saleFailed?.(state, pick('retry:sale'), tools);
    expect(callNames(tools.calls)).toEqual(['findRecentSale']);
    expect(result?.saleId).toBeUndefined();
    expect(result?.state).toMatchObject({ step: 'summary', quote: changed, revision: 2 });
    expect(result?.replies[0]).toEqual(text(msg.priceChanged));
    const reply = result?.replies[1];
    if (reply?.type !== 'buttons') throw new Error('expected buttons');
    expect(reply.body).toBe(msg.summary({ ...base, quote: changed }));
    expect(reply.buttons.map(b => b.id)).toEqual([
      'summary:confirm:2',
      'summary:fix',
      'summary:cancel',
    ]);
  });

  it('tentar de novo com mesmo preço envia a venda', async () => {
    const tools = createFakeTools({
      saleAttemptStatus: async () => 'failed',
      quote: async () => ({ unitPrice: 110, total: 110 }),
    });
    const result = await handlers.saleFailed?.(state, pick('retry:sale'), tools);
    expect(result?.saleId).toBe(4521);
    expect(callNames(tools.calls)).toEqual(['findRecentSale', 'checkpoint', 'createSale']);
    expect(tools.calls[2].args[0]).toEqual(order);
  });

  it('tentar de novo sem preço para o pagamento volta ao pagamento sem criar venda', async () => {
    const tools = createFakeTools({
      saleAttemptStatus: async () => 'failed',
      quote: async () => null,
    });
    const result = await handlers.saleFailed?.(state, pick('retry:sale'), tools);
    expect(callNames(tools.calls)).not.toContain('checkpoint');
    expect(callNames(tools.calls)).not.toContain('createSale');
    expect(result?.state?.step).toBe('choosePayment');
    expect(result?.state?.payment).toBeUndefined();
    expect(result?.replies[0]).toEqual(text(msg.noPriceForPayment));
  });

  it('tentar de novo com tentativa incerta chama atendente sem consultar venda nem criar', async () => {
    const saleAttemptStatus = vi.fn(async () => 'uncertain' as const);
    const tools = createFakeTools({ saleAttemptStatus });
    const result = await handlers.saleFailed?.(state, pick('retry:sale'), tools);
    expect(result).toEqual({
      state: { ...state, step: 'creatingSale' },
      replies: [text(msg.saleUncertain)],
    });
    expect(saleAttemptStatus).toHaveBeenCalledOnce();
    expectUncertainHandoff(tools.calls);
    expect(callNames(tools.calls)).toEqual(['requestHandoff']);
  });

  it('outra entrada repete o botão de tentar de novo sem criar venda', async () => {
    const tools = createFakeTools();
    const result = await handlers.saleFailed?.(
      state,
      { phone: FAKE_PHONE, content: { type: 'text', text: 'oi' } },
      tools,
    );
    expect(result?.state?.step).toBe('saleFailed');
    expect(tools.calls).toEqual([]);
  });

  it('cancelar depois da falha acha a venda criada e avisa o número em vez de cancelar', async () => {
    const seen: unknown[] = [];
    const tools = createFakeTools({
      findRecentSale: async (order, since) => {
        seen.push(order, since);
        return 888;
      },
    });
    const result = await cancelAfterFailedSale(state, tools);
    expect(result).toEqual({
      state: null,
      replies: [text(`${msg.saleCreated(888, 110)}\n${msg.saleClosing}`)],
      saleId: 888,
    });
    expect(seen[0]).toEqual(order);
    expect(seen[1]).toEqual(new Date('2026-10-21T15:00:00.000Z'));
    expect(tools.calls).not.toContainEqual({
      name: 'track',
      args: [{ name: 'order_cancelled' }],
    });
  });

  it('cancelar depois da falha sem venda encontrada cancela normalmente', async () => {
    const tools = createFakeTools();
    const result = await cancelAfterFailedSale(state, tools);
    expect(result).toEqual({ state: null, replies: [text(msg.cancelled)] });
    expect(tools.calls).toContainEqual({ name: 'track', args: [{ name: 'order_cancelled' }] });
  });
});

describe('resumo e correção digitados, sem IA', () => {
  const say = (body: string): FlowInput => ({
    phone: FAKE_PHONE,
    content: { type: 'text', text: body },
  });
  const interprets = (tools: ReturnType<typeof createFakeTools>) =>
    tools.calls.filter(call => call.name === 'interpret');

  it.each(['sim', 'pode confirmar', 'confirmar', 'ok'])(
    '"%s" confirma o resumo atual e cria a venda',
    async raw => {
      const tools = createFakeTools();
      const result = await handlers.summary?.(base, say(raw), tools);
      expect(callNames(tools.calls)).toContain('createSale');
      expect(result?.saleId).toBeDefined();
      expect(interprets(tools)).toEqual([]);
    },
  );

  it('número solto no resumo não confirma a venda', async () => {
    const tools = createFakeTools();
    await handlers.summary?.(base, say('1'), tools);
    expect(callNames(tools.calls)).not.toContain('createSale');
  });

  it.each(['não', 'corrigir', 'quero mudar', 'tá errado'])(
    '"%s" abre a correção sem criar venda nem chamar o LLM',
    async raw => {
      const tools = createFakeTools();
      const result = await handlers.summary?.(base, say(raw), tools);
      expect(result?.state?.step).toBe('chooseCorrection');
      expect(callNames(tools.calls)).not.toContain('createSale');
      expect(interprets(tools)).toEqual([]);
    },
  );

  it.each([
    ['endereço', 'address'],
    ['pagamento', 'payment'],
    ['produto', 'product'],
    ['forma de pagamento', 'payment'],
    ['2', 'address'],
  ])('correção "%s" corrige %s sem LLM', async (raw, what) => {
    const tools = createFakeTools();
    const state: OrderState = { ...base, step: 'chooseCorrection' };
    const result = await handlers.chooseCorrection?.(state, say(raw), tools);
    expect(interprets(tools)).toEqual([]);
    if (what === 'address') expect(result?.state?.address).toBeUndefined();
    if (what === 'payment') expect(result?.state?.payment).toBeUndefined();
    if (what === 'product') expect(result?.state?.product).toBeUndefined();
  });
});
