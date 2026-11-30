import type { PinoLogger } from 'nestjs-pino';
import type { RedisService } from 'src/infra/cache/redis.service';
import { runFlow } from 'src/modules/conversation/flow/flow';
import type { FlowInput, OrderState } from 'src/modules/conversation/flow/flow.types';
import { ConversationRepository } from 'src/modules/conversation/state/conversation.repository';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeCache } from '../../../../support/infra/cache/testing/fake-cache';
import {
  createFakeTools,
  FAKE_PHONE,
} from '../../../../support/modules/conversation/flow/testing/fake-tools';

const address = {
  street: 'Rua das Flores',
  number: '120',
  neighborhood: 'Centro',
  city: 'Teresina',
  state: 'PI',
};

const summary: OrderState = {
  step: 'summary',
  revision: 1,
  purchaseStarted: true,
  customer: { id: 1, name: 'Maria da Silva', tagId: null },
  addresses: [address],
  address,
  product: { id: 1, name: 'Botijão P13' },
  quantity: 1,
  payment: { type: 'PIX', label: 'Pix' },
  quote: { unitPrice: 110, total: 110 },
};

const confirm: FlowInput = {
  phone: FAKE_PHONE,
  content: { type: 'choice', id: 'summary:confirm:1', title: 'Confirmar' },
};

describe('confirmação depois de o pedido expirar', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function build() {
    const cache = createFakeCache();
    const logger = { setContext: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() };
    const repository = new ConversationRepository(
      cache as unknown as RedisService,
      logger as unknown as PinoLogger,
    );
    return { cache, repository };
  }

  const salesCreated = (calls: { name: string }[]) =>
    calls.filter(call => call.name === 'createSale').length;

  it('confirmar dentro do prazo de 900 s cria a venda', async () => {
    const { cache, repository } = build();
    await repository.saveOrder(FAKE_PHONE, summary);

    await cache.advance(899_000);
    const tools = createFakeTools();
    const result = await runFlow(await repository.loadOrder(FAKE_PHONE), confirm, tools);

    expect(salesCreated(tools.calls)).toBe(1);
    expect(result.saleId).toBe(4521);
  });

  it('confirmar depois de o pedido expirar não cria venda', async () => {
    const { cache, repository } = build();
    await repository.saveOrder(FAKE_PHONE, summary);

    await cache.advance(900_000);
    const loaded = await repository.loadOrder(FAKE_PHONE);
    const tools = createFakeTools();
    const result = await runFlow(loaded, confirm, tools);

    expect(loaded).toBeNull();
    expect(salesCreated(tools.calls)).toBe(0);
    expect(result.saleId).toBeUndefined();
  });
});
