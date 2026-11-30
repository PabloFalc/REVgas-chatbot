import type { Interpretation } from 'src/modules/assistant/contracts/assistant.types';
import type { OrderState } from 'src/modules/conversation/flow/flow.types';
import {
  applyInterpretation,
  type Catalog,
} from 'src/modules/conversation/flow/understanding/apply-interpretation';
import { describe, expect, it } from 'vitest';

const p13 = { id: 1, name: 'Botijão P13' };
const p45 = { id: 2, name: 'Botijão P45' };
const pix = { type: 'PIX', label: 'Pix' };
const money = { type: 'MONEY', label: 'Dinheiro' };
const catalog: Catalog = { products: [p13, p45], payments: [pix, money] };

function result(partial: Partial<Interpretation>): Interpretation {
  return { intent: 'order', confidence: 0.9, ...partial };
}

describe('applyInterpretation', () => {
  it('sem campo aproveitável devolve null', () => {
    const state: OrderState = { step: 'summary', customer: {} };
    expect(applyInterpretation(state, result({}), catalog)).toBeNull();
    expect(applyInterpretation(state, result({ products: ['Lenha'] }), catalog)).toBeNull();
    expect(applyInterpretation(state, result({ payment: 'BITCOIN' }), catalog)).toBeNull();
  });

  it('quantidade inválida é ignorada', () => {
    const state: OrderState = { step: 'summary', customer: {}, product: p13, quantity: 2 };
    expect(applyInterpretation(state, result({ quantity: 0 }), catalog)).toBeNull();
    expect(applyInterpretation(state, result({ quantity: 1.5 }), catalog)).toBeNull();
  });

  it('produto novo único troca o produto, limpa a cotação e a quantidade', () => {
    const state: OrderState = {
      step: 'summary',
      customer: {},
      product: p13,
      quantity: 2,
      quote: { unitPrice: 100, total: 200 },
    };
    const applied = applyInterpretation(state, result({ products: ['Botijão P45'] }), catalog);
    expect(applied?.state.product).toEqual(p45);
    expect(applied?.state.quantity).toBeUndefined();
    expect(applied?.state.quote).toBeUndefined();
    expect(applied?.notes).toEqual(['Botijão P45']);
    expect(applied?.changedFields).toEqual(['product']);
  });

  it('produto novo com quantidade guarda a quantidade e anota os dois', () => {
    const state: OrderState = { step: 'chooseProduct', customer: {} };
    const applied = applyInterpretation(
      state,
      result({ products: ['Botijão P13'], quantity: 3 }),
      catalog,
    );
    expect(applied?.state).toMatchObject({ product: p13, quantity: 3 });
    expect(applied?.notes).toEqual(['3x Botijão P13']);
    expect(applied?.changedFields).toEqual(['product', 'quantity']);
  });

  it('produtos ambíguos viram candidatos e removem o produto', () => {
    const state: OrderState = { step: 'summary', customer: {}, product: p13, quantity: 1 };
    const noCurrent: OrderState = { ...state, product: undefined };
    const applied = applyInterpretation(
      noCurrent,
      result({ products: ['Botijão P45', 'Botijão P13'], quantity: 2 }),
      catalog,
    );
    expect(applied?.state.product).toBeUndefined();
    expect(applied?.state.productCandidates).toHaveLength(2);
    expect(applied?.state.quantity).toBe(2);
    expect(applied?.notes).toEqual([]);
  });

  it('ambíguo que inclui o produto atual mantém o atual', () => {
    const state: OrderState = { step: 'summary', customer: {}, product: p13, quantity: 2 };
    const applied = applyInterpretation(
      state,
      result({ products: ['Botijão P13', 'Botijão P45'], payment: 'PIX' }),
      catalog,
    );
    expect(applied?.state.product).toEqual(p13);
    expect(applied?.state.productCandidates).toBeUndefined();
    expect(applied?.changedFields).toEqual(['payment']);
  });

  it('mesma quantidade não conta como mudança', () => {
    const state: OrderState = { step: 'summary', customer: {}, product: p13, quantity: 2 };
    const applied = applyInterpretation(state, result({ quantity: 2 }), catalog);
    expect(applied?.changedFields).toEqual([]);
    expect(applied?.state.quantity).toBe(2);
  });

  it('pagamento novo limpa cotação e troco; pagamento igual mantém', () => {
    const state: OrderState = {
      step: 'summary',
      customer: {},
      payment: money,
      changeFor: 300,
      quote: { unitPrice: 100, total: 100 },
    };
    const changed = applyInterpretation(state, result({ payment: 'pix' }), catalog);
    expect(changed?.state.payment).toEqual(pix);
    expect(changed?.state.changeFor).toBeUndefined();
    expect(changed?.state.quote).toBeUndefined();
    expect(changed?.notes).toEqual(['Pix']);
    expect(changed?.changedFields).toEqual(['payment']);

    const same = applyInterpretation(state, result({ payment: 'Dinheiro' }), catalog);
    expect(same?.state.changeFor).toBe(300);
    expect(same?.changedFields).toEqual([]);
  });

  it('endereço em texto guarda o texto e descarta o endereço atual', () => {
    const state: OrderState = {
      step: 'summary',
      customer: {},
      draftAddress: { street: 'Rua A' },
      missingField: 'number',
      pendingAddressText: 'antigo',
    };
    const applied = applyInterpretation(state, result({ address: '  rua X, 10 ' }), catalog);
    expect(applied?.state.pendingAddressText).toBe('rua X, 10');
    expect(applied?.state.draftAddress).toBeUndefined();
    expect(applied?.state.missingField).toBeUndefined();
    expect(applied?.notes).toEqual(['entrega em outro endereço']);
    expect(applied?.changedFields).toEqual(['address']);
  });

  it('novo endereço sem texto apaga o texto pendente', () => {
    const state: OrderState = { step: 'summary', customer: {}, pendingAddressText: 'antigo' };
    const applied = applyInterpretation(state, result({ newAddress: true }), catalog);
    expect(applied?.state.pendingAddressText).toBeUndefined();
  });

  it('não altera o estado recebido', () => {
    const state: OrderState = { step: 'summary', customer: {}, product: p13, quantity: 1 };
    const before = structuredClone(state);
    applyInterpretation(state, result({ products: ['Botijão P45'], quantity: 4 }), catalog);
    expect(state).toEqual(before);
  });
});
