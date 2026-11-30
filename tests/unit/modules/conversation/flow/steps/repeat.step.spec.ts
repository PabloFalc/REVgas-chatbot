import {
  type FlowInput,
  type OrderState,
  ToolError,
} from 'src/modules/conversation/flow/flow.types';
import { msg } from 'src/modules/conversation/flow/messages/messages';
import { buttons, text } from 'src/modules/conversation/flow/messages/replies';
import { nextStep } from 'src/modules/conversation/flow/routing/next-step';
import { handlers } from 'src/modules/conversation/flow/steps/index';
import { offerOrNext } from 'src/modules/conversation/flow/steps/repeat.step';
import type { LastOrder } from 'src/modules/customer/contracts/customer.types';
import { describe, expect, it, vi } from 'vitest';
import {
  createFakeTools,
  FAKE_PHONE,
} from '../../../../../support/modules/conversation/flow/testing/fake-tools';

const address = {
  street: 'Rua das Flores',
  number: '120',
  neighborhood: 'Centro',
  city: 'Teresina',
  state: 'PI',
};

const lastOrder: LastOrder = { productId: 1, quantity: 1, paymentType: 'PIX', address };

const base: OrderState = {
  step: 'askCpfPrefix',
  customer: { id: 1, name: 'Maria da Silva', tagId: null },
  addresses: [address],
  lastOrder,
};

const pick = (id: string): FlowInput => ({
  phone: FAKE_PHONE,
  content: { type: 'choice', id, title: id },
});

const say = (body: string): FlowInput => ({
  phone: FAKE_PHONE,
  content: { type: 'text', text: body },
});

const answer = (
  state: OrderState | null,
  input: FlowInput,
  tools: ReturnType<typeof createFakeTools>,
) => handlers.offerRepeat?.(state as OrderState, input, tools);

describe('offerOrNext', () => {
  it('oferece com o pedido e os botões', async () => {
    const result = await offerOrNext(base, createFakeTools());
    const offer = result.state?.repeatOffer;
    expect(offer).toBeDefined();
    if (!offer) return;
    expect(result.state?.step).toBe('offerRepeat');
    expect(result.replies).toEqual([
      buttons(msg.offerRepeat(offer), [
        { id: 'repeat:yes', title: 'Repetir' },
        { id: 'repeat:new', title: 'Novo pedido' },
      ]),
    ]);
    expect(msg.offerRepeat(offer)).toBe(
      'Quer repetir seu último pedido?\n1× Botijão P13 · Pix · Total R$ 110,00\nRua das Flores, 120 – Centro',
    );
  });

  it('Repetir vai ao resumo com o preço do quote de hoje', async () => {
    const tools = createFakeTools();
    const offered = await offerOrNext(base, tools);
    const result = await answer(offered.state, pick('repeat:yes'), tools);
    expect(result?.state?.step).toBe('summary');
    expect(result?.state?.quote?.total).toBe(110);
    expect(result?.state?.address).toEqual(address);
    expect(tools.calls.some(call => call.name === 'createSale')).toBe(false);
  });

  it('Repetir em dinheiro pergunta o troco', async () => {
    const tools = createFakeTools();
    const offered = await offerOrNext(
      { ...base, lastOrder: { ...lastOrder, paymentType: 'MONEY' } },
      tools,
    );
    const result = await answer(offered.state, pick('repeat:yes'), tools);
    expect(result?.state?.step).toBe('askNeedsChange');
  });

  it('Repetir com quantidade acima do estoque atual volta à quantidade', async () => {
    const tools = createFakeTools({
      listProducts: async () => [{ id: 1, name: 'Botijão P13', stock: 2 }],
    });
    const offered = await offerOrNext({ ...base, lastOrder: { ...lastOrder, quantity: 5 } }, tools);
    const result = await answer(offered.state, pick('repeat:yes'), tools);
    expect(result?.state?.step).toBe('chooseQuantity');
    expect(result?.state?.quantity).toBeUndefined();
    expect(result?.state?.quote).toBeUndefined();
    expect(result?.replies[0]).toEqual(text(msg.stockLimit(2, 'Botijão P13')));
  });

  it('Novo pedido segue o fluxo normal', async () => {
    const tools = createFakeTools();
    const offered = await offerOrNext(base, tools);
    const result = await answer(offered.state, pick('repeat:new'), tools);
    expect(result?.state?.step).toBe('chooseAddress');
    expect(result?.state?.product).toBeUndefined();
  });

  describe('não oferece', () => {
    const expectPlain = async (
      state: OrderState,
      overrides: Parameters<typeof createFakeTools>[0],
    ) => {
      const result = await offerOrNext(state, createFakeTools(overrides));
      const plain = await nextStep(state, createFakeTools(overrides));
      expect(result).toEqual(plain);
      expect(result.state?.step).not.toBe('offerRepeat');
    };

    it('produto fora de listProducts', async () => {
      await expectPlain(base, { listProducts: async () => [{ id: 2, name: 'Botijão P45' }] });
    });

    it('pagamento fora de listPaymentOptions', async () => {
      await expectPlain(base, {
        listPaymentOptions: async () => [{ type: 'MONEY', label: 'Dinheiro' }],
      });
    });

    it('quote nulo', async () => {
      await expectPlain(base, { quote: async () => null });
    });

    it('estado já tem produto vindo de texto livre', async () => {
      await expectPlain({ ...base, product: { id: 2, name: 'Botijão P45' } }, {});
    });
  });

  describe('falha numa consulta da oferta segue o fluxo normal', () => {
    const boom = async () => {
      throw new ToolError(new Error('fora'));
    };

    it.each([
      ['listProducts', { listProducts: boom }],
      ['listPaymentOptions', { listPaymentOptions: boom }],
      ['quote', { quote: boom }],
    ] as const)('%s', async (_name, overrides) => {
      const result = await offerOrNext(base, createFakeTools(overrides));
      const plain = await nextStep(base, createFakeTools());
      expect(result).toEqual(plain);
      expect(result.state?.step).toBe('chooseAddress');
    });

    it('erro comum (bug) não é escondido', async () => {
      const tools = createFakeTools({
        listProducts: async () => {
          throw new TypeError('bug');
        },
      });
      await expect(offerOrNext(base, tools)).rejects.toThrow('bug');
    });
  });

  it.each(['sim', 'Repetir', ' SIM ', 'pode repetir', 'o mesmo', '1'])(
    '"%s" digitado repete o pedido',
    async body => {
      const tools = createFakeTools();
      const spy = vi.spyOn(tools, 'interpret');
      const offered = await offerOrNext(base, tools);
      const result = await answer(offered.state, say(body), tools);
      expect(result?.state?.step).toBe('summary');
      expect(result?.state?.quote?.total).toBe(110);
      expect(result?.state?.repeatOffer).toBeUndefined();
      expect(spy).not.toHaveBeenCalled();
    },
  );

  it.each(['novo', 'Novo pedido', 'não', 'nao', 'outro', 'um diferente', '2'])(
    '"%s" digitado começa um pedido novo',
    async body => {
      const tools = createFakeTools();
      const spy = vi.spyOn(tools, 'interpret');
      const offered = await offerOrNext(base, tools);
      const result = await answer(offered.state, say(body), tools);
      expect(result?.state?.step).toBe('chooseAddress');
      expect(result?.state?.product).toBeUndefined();
      expect(result?.state?.repeatOffer).toBeUndefined();
      expect(spy).not.toHaveBeenCalled();
    },
  );

  it('texto digitado na oferta passa pela IA', async () => {
    const tools = createFakeTools({
      interpret: async () => ({
        intent: 'order',
        confidence: 0.9,
        products: ['Botijão P13'],
        quantity: 3,
      }),
    });
    const offered = await offerOrNext(base, tools);
    const result = await answer(offered.state, say('quero 3'), tools);
    expect(result?.replies[0]).toEqual({ type: 'text', text: msg.noted(['3x Botijão P13']) });
    expect(result?.state?.quantity).toBe(3);
  });
});
