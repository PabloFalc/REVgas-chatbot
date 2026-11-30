import type { Interpretation } from 'src/modules/assistant/contracts/assistant.types';
import type { Reply } from 'src/modules/conversation/contracts/conversation.types';
import { runFlow } from 'src/modules/conversation/flow/flow';
import type { FlowInput, OrderState } from 'src/modules/conversation/flow/flow.types';
import { describe, expect, it } from 'vitest';
import {
  createFakeTools,
  FAKE_PHONE,
} from '../../../../support/modules/conversation/flow/testing/fake-tools';

const say = (body: string): FlowInput => ({
  phone: FAKE_PHONE,
  content: { type: 'text', text: body },
});
const pick = (id: string): FlowInput => ({
  phone: FAKE_PHONE,
  content: { type: 'choice', id, title: id },
});

function bodyOf(reply: Reply): string {
  return reply.type === 'text' ? reply.text : reply.body;
}

describe('IA que devolve preço (INV-03, CRG-35)', () => {
  it('ignora preço devolvido pela IA e mantém a cotação do catálogo', async () => {
    const interpreted = {
      intent: 'order',
      products: ['Botijão P13'],
      quantity: 2,
      payment: 'Pix',
      confidence: 0.95,
      price: 1,
      unitPrice: 1,
      total: 2,
    } as Interpretation;
    const tools = createFakeTools({ interpret: async () => interpreted });

    const first = await runFlow(null, say('quero 2 botijões P13 no pix'), tools);
    const summary = await runFlow(first.state as OrderState, pick('address:0'), tools);

    expect(summary.state?.step).toBe('summary');
    expect(summary.state?.quote).toEqual({ unitPrice: 110, total: 220 });
    const shown = summary.replies.map(bodyOf).join('\n');
    expect(shown).toContain('R$ 220,00');
    expect(shown).not.toMatch(/R\$ 1,00|R\$ 2,00/);
    const quotes = tools.calls.filter(call => call.name === 'quote');
    expect(quotes.length).toBeGreaterThan(0);
    for (const call of quotes) {
      expect(call.args[1]).toBe(1);
      expect(call.args[2]).toBe('PIX');
      expect(call.args[3]).toBe(2);
    }

    const confirmed = await runFlow(
      summary.state as OrderState,
      pick(`summary:confirm:${summary.state?.revision}`),
      tools,
    );
    expect(confirmed.saleId).toBe(4521);
    const sale = tools.calls.find(call => call.name === 'createSale')?.args[0];
    expect(sale).toMatchObject({ productId: 1, quantity: 2, unitPrice: 110, total: 220 });
  });
});
