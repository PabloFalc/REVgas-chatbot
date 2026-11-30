import type { FlowInput, OrderState } from 'src/modules/conversation/flow/flow.types';
import { HANDOFF_CHOICE, offer } from 'src/modules/conversation/flow/human-handoff/handoff';
import { msg } from 'src/modules/conversation/flow/messages/messages';
import { text } from 'src/modules/conversation/flow/messages/replies';
import { asks, handlers } from 'src/modules/conversation/flow/steps/index';
import { describe, expect, it, vi } from 'vitest';
import {
  createFakeTools,
  FAKE_PHONE,
} from '../../../../../support/modules/conversation/flow/testing/fake-tools';

const say = (body: string): FlowInput => ({
  phone: FAKE_PHONE,
  content: { type: 'text', text: body },
});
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
const options = [
  { type: 'PIX', label: 'Pix' },
  { type: 'MONEY', label: 'Dinheiro' },
  { type: 'CARTAO_DE_CREDITO', label: 'Cartão de crédito' },
];

const base: OrderState = {
  step: 'choosePayment',
  customer: { id: 1, name: 'Maria da Silva', tagId: null },
  address,
  product: { id: 1, name: 'Botijão P13' },
  quantity: 2,
};

describe('invalidChange', () => {
  it('pede o valor do troco antes de explicar o limite', () => {
    expect(msg.invalidChange(220)).toBe(
      'Troco para quanto? Manda um valor só, de no mínimo R$ 220,00.',
    );
  });
});

describe('choosePayment', () => {
  it('até 3 formas viram botões pay:<TYPE>', async () => {
    const result = await asks.choosePayment?.(base, createFakeTools());
    const reply = result?.replies[0];
    if (reply?.type !== 'buttons') throw new Error('expected buttons');
    expect(reply.buttons.map(b => b.id)).toEqual(['pay:PIX', 'pay:MONEY', 'pay:CARTAO_DE_CREDITO']);
    expect(result?.state?.paymentOptions).toEqual(options);
  });

  it('mostra só as formas com preço para o produto e o cliente', async () => {
    const tools = createFakeTools({
      quote: async (_customer, _productId, paymentType, quantity) =>
        paymentType === 'CARTAO_DE_CREDITO' ? null : { unitPrice: 110, total: 110 * quantity },
    });
    const spy = vi.spyOn(tools, 'quote');
    const result = await asks.choosePayment?.(base, tools);
    const reply = result?.replies[0];
    if (reply?.type !== 'buttons') throw new Error('expected buttons');
    expect(reply.buttons.map(b => b.id)).toEqual(['pay:PIX', 'pay:MONEY']);
    expect(result?.state?.paymentOptions).toEqual(options.slice(0, 2));
    expect(spy).toHaveBeenCalledWith({ id: 1, tagId: null }, 1, 'PIX', 2);
  });

  it('oferece atendente quando não há pagamento elegível', async () => {
    const tools = createFakeTools({ quote: async () => null });
    const result = await asks.choosePayment?.(base, tools);
    expect(result).toEqual({ state: base, replies: [offer(msg.noPaymentOption)] });
    const reply = result?.replies[0];
    if (reply?.type !== 'buttons') throw new Error('expected buttons');
    expect(reply.buttons.map(b => b.id)).toEqual([HANDOFF_CHOICE]);
    expect(tools.calls).toContainEqual({
      name: 'track',
      args: [{ name: 'payment_options_unavailable', amount: 3 }],
    });
  });

  it('oferece atendente quando a lista de formas vem vazia', async () => {
    const tools = createFakeTools({ listPaymentOptions: async () => [] });
    const result = await asks.choosePayment?.(base, tools);
    expect(result).toEqual({ state: base, replies: [offer(msg.noPaymentOption)] });
    expect(tools.calls).toContainEqual({
      name: 'track',
      args: [{ name: 'payment_options_unavailable', amount: 0 }],
    });
  });

  it('não cria venda quando opções de pagamento estão vazias', async () => {
    const tools = createFakeTools({ listPaymentOptions: async () => [] });
    const result = await asks.choosePayment?.(base, tools);
    expect(result?.state?.step).toBe('choosePayment');
    expect(result?.state?.payment).toBeUndefined();
    expect(result?.state?.quote).toBeUndefined();
    expect(result?.state?.paymentOptions).toBeUndefined();
    expect(tools.calls.map(call => call.name)).not.toContain('createSale');
  });

  it('sem produto escolhido mostra todas as formas, sem cotar', async () => {
    const { product: _product, ...withoutProduct } = base;
    const tools = createFakeTools();
    const spy = vi.spyOn(tools, 'quote');
    const result = await asks.choosePayment?.(withoutProduct, tools);
    expect(result?.state?.paymentOptions).toEqual(options);
    expect(spy).not.toHaveBeenCalled();
  });

  it('4 formas viram lista', async () => {
    const four = [...options, { type: 'BOLETO', label: 'Boleto' }];
    const result = await asks.choosePayment?.(
      base,
      createFakeTools({ listPaymentOptions: async () => four }),
    );
    expect(result?.replies[0].type).toBe('list');
  });

  it('pix cota e vai direto ao resumo', async () => {
    const tools = createFakeTools();
    const state: OrderState = { ...base, paymentOptions: options };
    const result = await handlers.choosePayment?.(state, pick('pay:PIX'), tools);
    expect(result?.state?.payment).toEqual(options[0]);
    expect(result?.state?.quote).toEqual({ unitPrice: 110, total: 220 });
    expect(result?.state?.step).toBe('summary');
  });

  it('dinheiro pergunta o troco e limpa cotação e troco anteriores', async () => {
    const state: OrderState = {
      ...base,
      paymentOptions: options,
      payment: options[0],
      quote: { unitPrice: 1, total: 1 },
      changeFor: 500,
    };
    const result = await handlers.choosePayment?.(state, pick('pay:MONEY'), createFakeTools());
    expect(result?.state?.quote).toEqual({ unitPrice: 110, total: 220 });
    expect(result?.state?.changeFor).toBeUndefined();
    expect(result?.state?.step).toBe('askNeedsChange');
  });

  describe('troco junto com a forma de pagamento', () => {
    const state: OrderState = { ...base, paymentOptions: options };

    it.each([
      'dinheiro, troco pra 300',
      'dinheiro troco para 300',
      'Dinheiro. Troco de 300 reais',
      'dinheiro troco 300',
    ])('"%s" guarda o troco e vai ao resumo sem perguntar', async raw => {
      const tools = createFakeTools();
      const result = await handlers.choosePayment?.(state, say(raw), tools);
      expect(result?.state?.payment).toEqual(options[1]);
      expect(result?.state?.changeFor).toBe(300);
      expect(result?.state?.step).toBe('summary');
      expect(tools.calls.filter(call => call.name === 'interpret')).toEqual([]);
    });

    it('o resumo mostra o troco', async () => {
      const result = await handlers.choosePayment?.(
        state,
        say('dinheiro, troco pra 300'),
        createFakeTools(),
      );
      expect(result?.state && msg.summary(result.state)).toContain('troco para R$ 300,00');
    });

    it('troco igual ao total vira sem troco', async () => {
      const result = await handlers.choosePayment?.(
        state,
        say('dinheiro, troco pra 220'),
        createFakeTools(),
      );
      expect(result?.state?.changeFor).toBeNull();
      expect(result?.state?.step).toBe('summary');
    });

    it('troco menor que o total pede o valor de novo', async () => {
      const result = await handlers.choosePayment?.(
        state,
        say('dinheiro, troco pra 100'),
        createFakeTools(),
      );
      expect(result?.state?.step).toBe('askChangeAmount');
      expect(result?.state?.changeFor).toBeUndefined();
      expect(result?.replies).toEqual([text(msg.invalidChange(220))]);
    });

    it('sem valor, "dinheiro" continua perguntando o troco', async () => {
      const result = await handlers.choosePayment?.(state, say('dinheiro'), createFakeTools());
      expect(result?.state?.step).toBe('askNeedsChange');
      expect(result?.state?.changeFor).toBeUndefined();
    });

    it('troco com outra forma de pagamento é ignorado', async () => {
      const result = await handlers.choosePayment?.(
        state,
        say('pix, troco pra 100'),
        createFakeTools(),
      );
      expect(result?.state?.payment).toEqual(options[0]);
      expect(result?.state?.changeFor).toBeUndefined();
      expect(result?.state?.step).toBe('summary');
    });
  });

  it('forma desconhecida repete a pergunta', async () => {
    const state: OrderState = { ...base, paymentOptions: options };
    const result = await handlers.choosePayment?.(state, pick('pay:FIADO'), createFakeTools());
    expect(result?.state?.payment).toBeUndefined();
    expect(result?.state?.step).toBe('choosePayment');
    expect(result?.replies[0].type).toBe('buttons');
  });

  it('sem preço para a forma avisa e volta a escolher entre as que têm preço', async () => {
    const tools = createFakeTools({
      quote: async (_customer, _productId, paymentType, quantity) =>
        paymentType === 'PIX' ? null : { unitPrice: 110, total: 110 * quantity },
    });
    const state: OrderState = { ...base, paymentOptions: options };
    const result = await handlers.choosePayment?.(state, pick('pay:PIX'), tools);
    expect(result?.state?.step).toBe('choosePayment');
    expect(result?.state?.payment).toBeUndefined();
    expect(result?.replies[0]).toEqual(text(msg.noPriceForPayment));
    expect(result?.replies[1].type).toBe('buttons');
    expect(result?.state?.paymentOptions).toEqual(options.slice(1));
  });
});

describe('troco', () => {
  const money: OrderState = {
    ...base,
    step: 'askNeedsChange',
    payment: options[1],
    quote: { unitPrice: 110, total: 220 },
  };

  it('pergunta com o total e os botões change:no / change:yes', async () => {
    const result = await asks.askNeedsChange?.(money, createFakeTools());
    const reply = result?.replies[0];
    if (reply?.type !== 'buttons') throw new Error('expected buttons');
    expect(reply.body).toBe(msg.askNeedsChange(220));
    expect(reply.buttons.map(b => b.id)).toEqual(['change:no', 'change:yes']);
  });

  it('change:no grava troco nulo e vai ao resumo', async () => {
    const result = await handlers.askNeedsChange?.(money, pick('change:no'), createFakeTools());
    expect(result?.state?.changeFor).toBeNull();
    expect(result?.state?.step).toBe('summary');
  });

  it('change:yes pede o valor', async () => {
    const result = await handlers.askNeedsChange?.(money, pick('change:yes'), createFakeTools());
    expect(result?.state?.step).toBe('askChangeAmount');
    expect(result?.replies).toEqual([text(msg.askChangeAmount)]);
  });

  it('troco 200 com total 220 é recusado', async () => {
    const state: OrderState = { ...money, step: 'askChangeAmount' };
    const result = await handlers.askChangeAmount?.(state, say('200'), createFakeTools());
    expect(result).toEqual({ state, replies: [text(msg.invalidChange(220))] });
  });

  it('valor igual ao total vira sem troco e segue ao resumo', async () => {
    const state: OrderState = { ...money, step: 'askChangeAmount' };
    const result = await handlers.askChangeAmount?.(state, say('220'), createFakeTools());
    expect(result?.state?.changeFor).toBeNull();
    expect(result?.state?.step).toBe('summary');
  });

  it('valor menor que o total e texto inválido são recusados', async () => {
    const state: OrderState = { ...money, step: 'askChangeAmount' };
    const lower = await handlers.askChangeAmount?.(state, say('219'), createFakeTools());
    const junk = await handlers.askChangeAmount?.(state, say('0'), createFakeTools());
    const loose = await handlers.askChangeAmount?.(state, say('abc'), createFakeTools());
    expect(lower?.replies).toEqual([text(msg.invalidChange(220))]);
    expect(junk?.replies).toEqual([text(msg.invalidChange(220))]);
    expect(loose?.replies).toEqual([text(msg.invalidChange(220))]);
    expect(loose?.misunderstood).toBe(true);
  });

  describe('valor com palavras', () => {
    const asking: OrderState = {
      ...money,
      step: 'askChangeAmount',
      quantity: 1,
      quote: { unitPrice: 110, total: 110 },
    };

    it.each([
      ['200 reais', 200],
      ['troco pra 200', 200],
      ['R$ 200,00', 200],
      ['para 150', 150],
      ['Troco de 120 reais', 120],
    ])('%s é aceito sem IA', async (raw, value) => {
      const tools = createFakeTools();
      const spy = vi.spyOn(tools, 'interpret');
      const result = await handlers.askChangeAmount?.(asking, say(raw), tools);
      expect(result?.state?.changeFor).toBe(value);
      expect(result?.state?.step).toBe('summary');
      expect(spy).not.toHaveBeenCalled();
    });

    it('"100 reais" abaixo do total pede outro valor sem IA', async () => {
      const tools = createFakeTools();
      const spy = vi.spyOn(tools, 'interpret');
      const result = await handlers.askChangeAmount?.(asking, say('100 reais'), tools);
      expect(result).toEqual({ state: asking, replies: [text(msg.invalidChange(110))] });
      expect(spy).not.toHaveBeenCalled();
    });

    it.each(['troco de 50 e 100', '100 e 50', '1e3', '200 ou 300 reais', '200 300', '1 000'])(
      '"%s" com mais de um valor não é aceito',
      async raw => {
        const tools = createFakeTools();
        const result = await handlers.askChangeAmount?.(asking, say(raw), tools);
        expect(result?.state).toEqual(asking);
        expect(result?.state?.changeFor).toBeUndefined();
        expect(result?.replies).toEqual([text(msg.invalidChange(110))]);
      },
    );

    it('a IA não muda a quantidade no troco', async () => {
      const tools = createFakeTools({
        interpret: async () => ({ intent: 'order', quantity: 200, confidence: 0.9 }),
      });
      const result = await handlers.askChangeAmount?.(asking, say('quero de 200 mangos'), tools);
      expect(result?.state).toEqual(asking);
      expect(result?.replies).toEqual([text(msg.invalidChange(110))]);
      expect(result?.misunderstood).toBe(true);
    });
  });

  it('troco válido em formato brasileiro segue ao resumo', async () => {
    const state: OrderState = { ...money, step: 'askChangeAmount' };
    const result = await handlers.askChangeAmount?.(state, say('R$ 250,00'), createFakeTools());
    expect(result?.state?.changeFor).toBe(250);
    expect(result?.state?.step).toBe('summary');
  });
});

describe('pagamento digitado, sem IA', () => {
  const four = [
    { type: 'PIX', label: 'Pix' },
    { type: 'MONEY', label: 'Dinheiro' },
    { type: 'CARTAO_DE_CREDITO', label: 'Cartão de crédito' },
    { type: 'CARTAO_DE_DEBITO', label: 'Cartão de débito' },
  ];
  const state: OrderState = { ...base, paymentOptions: four };
  const interprets = (tools: ReturnType<typeof createFakeTools>) =>
    tools.calls.filter(call => call.name === 'interpret');

  it.each([
    ['cartão de débito', 'CARTAO_DE_DEBITO'],
    ['debito', 'CARTAO_DE_DEBITO'],
    ['dinehiro', 'MONEY'],
    ['pix', 'PIX'],
    ['credito', 'CARTAO_DE_CREDITO'],
    ['2', 'MONEY'],
    ['a quarta', 'CARTAO_DE_DEBITO'],
    ['vou pagar no pix', 'PIX'],
    ['espécie', 'MONEY'],
  ])('"%s" seleciona %s sem chamar o LLM', async (raw, type) => {
    const tools = createFakeTools();
    const result = await handlers.choosePayment?.(state, say(raw), tools);
    expect(result?.state?.payment?.type).toBe(type);
    expect(interprets(tools)).toEqual([]);
  });

  it('"cartão" casa com crédito e débito: pergunta de novo sem chamar o LLM', async () => {
    const tools = createFakeTools();
    const result = await handlers.choosePayment?.(state, say('cartão'), tools);
    expect(result?.state?.payment).toBeUndefined();
    expect(result?.state?.step).toBe('choosePayment');
    expect(result?.replies[0]).toEqual(text(msg.ambiguousChoice));
    expect(interprets(tools)).toEqual([]);
  });

  it('assunto sem relação ainda vai ao LLM', async () => {
    const tools = createFakeTools();
    await handlers.choosePayment?.(state, say('qual o horário de vocês'), tools);
    expect(interprets(tools)).toHaveLength(1);
  });

  describe('troco opcional', () => {
    const money: OrderState = {
      ...base,
      step: 'askNeedsChange',
      payment: options[1],
      quote: { unitPrice: 110, total: 220 },
    };

    it.each(['não', 'Não preciso', 'não precisa', 'sem', 'nenhum', 'sem troco'])(
      '"%s" pula o troco de primeira, sem LLM',
      async raw => {
        const tools = createFakeTools();
        const result = await handlers.askNeedsChange?.(money, say(raw), tools);
        expect(result?.state?.changeFor).toBeNull();
        expect(result?.state?.step).toBe('summary');
        expect(interprets(tools)).toEqual([]);
      },
    );

    it.each(['sim', 'preciso de troco', 'quero troco'])('"%s" pede o valor', async raw => {
      const tools = createFakeTools();
      const result = await handlers.askNeedsChange?.(money, say(raw), tools);
      expect(result?.state?.step).toBe('askChangeAmount');
      expect(interprets(tools)).toEqual([]);
    });

    it('"troco para 300" já informa o valor', async () => {
      const result = await handlers.askNeedsChange?.(
        money,
        say('troco para 300'),
        createFakeTools(),
      );
      expect(result?.state?.changeFor).toBe(300);
    });

    it('"não preciso" no valor do troco também pula', async () => {
      const state: OrderState = { ...money, step: 'askChangeAmount' };
      const tools = createFakeTools();
      const result = await handlers.askChangeAmount?.(state, say('não preciso'), tools);
      expect(result?.state?.changeFor).toBeNull();
      expect(result?.state?.step).toBe('summary');
      expect(interprets(tools)).toEqual([]);
    });
  });
});
