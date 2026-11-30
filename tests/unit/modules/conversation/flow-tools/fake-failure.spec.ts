import type { PinoLogger } from 'nestjs-pino';
import type { RedisService } from 'src/infra/cache/redis.service';
import { FakeRevgasClient } from 'src/integrations/revgas/fake-revgas.client';
import type { RevgasFailureKind } from 'src/integrations/revgas/testing/failure-queue';
import { describe, expect, it, vi } from 'vitest';
import type { AddressService } from 'src/modules/address/address.service';
import type { AiUsageRepository } from 'src/modules/assistant/ai-usage.repository';
import type { AssistantGateway } from 'src/modules/assistant/assistant.gateway';
import { CatalogRepository } from 'src/modules/catalog/catalog.repository';
import { CustomerRepository } from 'src/modules/customer/customer.repository';
import type { HandoffService } from 'src/modules/handoff/handoff.service';
import type { KnowledgeService } from 'src/modules/knowledge/knowledge.service';
import type { BotEventsRepository } from 'src/modules/metrics/bot-events.repository';
import type { MetricEvent } from 'src/modules/metrics/contracts/metrics.types';
import type { SaleAttemptStatus } from 'src/modules/order/contracts/order.types';
import { OrderRepository } from 'src/modules/order/order.repository';
import { OrderService } from 'src/modules/order/order.service';
import type { SaleAttemptsRepository } from 'src/modules/order/sale-attempts/sale-attempts.repository';
import { runFlow } from 'src/modules/conversation/flow/flow';
import type { FlowInput, OrderState, StepResult } from 'src/modules/conversation/flow/flow.types';
import { msg } from 'src/modules/conversation/flow/messages/messages';
import type { ConversationRepository } from 'src/modules/conversation/state/conversation.repository';
import { FlowToolsService } from 'src/modules/conversation/flow-tools/flow-tools';

const PHONE = '5586988887777';
const CYCLE = '6f1c2b8e-4a1d-4c8e-9f3a-2b7d5e0c1a90';

const repliesText = (result: StepResult) => JSON.stringify(result.replies).replaceAll('\\n', '\n');

function setup() {
  const revgas = new FakeRevgasClient();
  const cache = new Map<string, unknown>();
  const redis = {
    get: async ({ prefix, key }: { prefix: string; key: string }) =>
      cache.get(`${prefix}:${key}`) ?? null,
    set: async ({ prefix, key, value }: { prefix: string; key: string; value: unknown }) => {
      cache.set(`${prefix}:${key}`, JSON.parse(JSON.stringify(value)));
    },
  } as unknown as RedisService;

  const events: MetricEvent[] = [];
  const attempt: { status: SaleAttemptStatus | null; erpSaleId?: number } = { status: null };
  const attempts = {
    begin: vi.fn(async () => {
      attempt.status = 'pending';
    }),
    finish: vi.fn(
      async (_cycle: string, outcome: { status: SaleAttemptStatus; erpSaleId?: number }) => {
        attempt.status = outcome.status;
        attempt.erpSaleId = outcome.erpSaleId;
      },
    ),
    statusOf: vi.fn(async () => attempt.status),
  };
  const handoff = {
    requestHandoff: vi.fn(async () => ({ status: 'queued', open: true, nextOpening: null })),
    serviceHours: vi.fn(async () => ({ open: true, nextOpening: null, windows: [] })),
  };
  const logger = { setContext: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() };
  const verified = new Map<string, number>();

  const service = new FlowToolsService(
    new CustomerRepository(revgas),
    new CatalogRepository(revgas, redis, logger as unknown as PinoLogger),
    new OrderService(
      new OrderRepository(revgas, true),
      attempts as unknown as SaleAttemptsRepository,
      logger as unknown as PinoLogger,
    ),
    {
      fromCep: vi.fn(async () => ({
        street: 'Rua das Flores',
        neighborhood: 'Centro',
        city: 'Teresina',
        state: 'PI',
        postalCode: '64000000',
      })),
      fromText: vi.fn(async () => null),
    } as unknown as AddressService,
    {
      interpret: vi.fn(async () => null),
      readName: vi.fn(async () => null),
    } as unknown as AssistantGateway,
    {
      verifiedCustomer: async (phone: string) => verified.get(phone) ?? null,
      markVerified: async (phone: string, id: number) => {
        verified.set(phone, id);
      },
      registerCpfMismatch: async () => 1,
      isBlocked: async () => false,
      registerMisunderstood: async () => 1,
      resetMisunderstood: async () => undefined,
      registerOffense: async () => 1,
    } as unknown as ConversationRepository,
    handoff as unknown as HandoffService,
    { answerQuestion: vi.fn(), topics: vi.fn(async () => []) } as unknown as KnowledgeService,
    { consume: async () => true } as unknown as AiUsageRepository,
    logger as unknown as PinoLogger,
    { record: (event: MetricEvent) => events.push(event) } as unknown as BotEventsRepository,
  );

  let state: OrderState | null = null;
  const send = async (content: FlowInput['content']): Promise<StepResult> => {
    const tools = service.forPhone(
      PHONE,
      async next => {
        state = next;
      },
      CYCLE,
    );
    const result = await runFlow(state, { phone: PHONE, content }, tools);
    state = result.state;
    return result;
  };
  const say = (body: string) => send({ type: 'text', text: body });
  const pick = (id: string) => send({ type: 'choice', id, title: id });

  return {
    revgas,
    say,
    pick,
    events,
    attempt,
    handoff,
    get state() {
      return state;
    },
  };
}

type Chat = ReturnType<typeof setup>;

async function reachAddressConfirmation(chat: Chat) {
  await chat.say('oi');
  await chat.say('Maria da Silva');
  await chat.say('123.456.789-09');
  await chat.say('64000-000');
  await chat.say('120');
}

async function reachSummary(chat: Chat) {
  await reachAddressConfirmation(chat);
  await chat.pick('address:ok');
  const [product] = (await chat.revgas.products.list()).data;
  await chat.pick(`product:${product.id}`);
  await chat.pick('qty:2');
  await chat.pick('pay:PIX');
}

const CONFIRM = 'summary:confirm:1:6f1c2b8e';

describe('fluxo com falha injetada nos fakes de integração', () => {
  describe('venda', () => {
    it.each<RevgasFailureKind>(['timeout', 'network', 'server_error', 'invalid_schema'])(
      '%s no POST da venda vira saleUncertain e handoff, sem repetir o POST',
      async kind => {
        const chat = setup();
        await reachSummary(chat);
        chat.revgas.sales.failNext(kind);

        const result = await chat.pick(CONFIRM);

        expect(result.saleId).toBeUndefined();
        expect(repliesText(result)).toContain(msg.saleUncertain);
        expect(chat.handoff.requestHandoff).toHaveBeenCalledWith(
          expect.objectContaining({ reason: 'sale_uncertain' }),
        );
        expect(chat.attempt.status).toBe('uncertain');
        expect(chat.events).toContainEqual(
          expect.objectContaining({ name: 'sale', outcome: 'failed' }),
        );
        expect((await chat.revgas.sales.list()).data).toHaveLength(0);
      },
    );

    it('validation (422) no POST da venda vira venda recusada e handoff de recusa', async () => {
      const chat = setup();
      await reachSummary(chat);
      chat.revgas.sales.failNext('validation');

      const result = await chat.pick(CONFIRM);

      expect(result.saleId).toBeUndefined();
      expect(repliesText(result)).toContain(msg.saleRejected);
      expect(chat.attempt.status).toBe('rejected');
      expect(chat.events).toContainEqual(
        expect.objectContaining({ name: 'sale', outcome: 'rejected' }),
      );
    });

    it.each<RevgasFailureKind>(['rate_limited', 'duplicate'])(
      '%s no POST da venda não confirma pedido que o ERP não devolveu',
      async kind => {
        const chat = setup();
        await reachSummary(chat);
        chat.revgas.sales.failNext(kind);

        const result = await chat.pick(CONFIRM);

        expect(result.saleId).toBeUndefined();
        expect(repliesText(result)).not.toContain('registrado na revenda');
        expect((await chat.revgas.sales.list()).data).toHaveLength(0);
      },
    );

    it('sem falha, a venda sai com o número do ERP', async () => {
      const chat = setup();
      await reachSummary(chat);

      const result = await chat.pick(CONFIRM);

      expect(result.saleId).toBeGreaterThan(0);
      expect(chat.attempt.status).toBe('registered');
    });
  });

  describe('cadastro de cliente', () => {
    it.each<RevgasFailureKind>(['timeout', 'network', 'server_error'])(
      '%s no POST do cliente responde indisponível, sem venda e com métrica',
      async kind => {
        const chat = setup();
        await reachAddressConfirmation(chat);
        chat.revgas.customers.failNext(kind);

        const result = await chat.pick('address:ok');

        expect(repliesText(result)).toContain(msg.unavailable);
        expect(chat.state?.step).toBe('confirmAddress');
        expect(chat.state?.customer.id).toBeUndefined();
        expect(chat.events).toContainEqual(
          expect.objectContaining({ name: 'customer_registration', outcome: 'failed' }),
        );
      },
    );

    it('duplicate (409) no POST do cliente leva ao handoff neutro de identidade', async () => {
      const chat = setup();
      await reachAddressConfirmation(chat);
      chat.revgas.customers.failNext('duplicate');

      const result = await chat.pick('address:ok');

      expect(result.state).toBeNull();
      expect(repliesText(result)).toContain(msg.identityHandoff);
      expect(chat.events).toContainEqual(
        expect.objectContaining({ name: 'customer_registration', outcome: 'duplicate' }),
      );
    });

    it('validation (422) no POST do cliente oferece corrigir, com métrica rejected', async () => {
      const chat = setup();
      await reachAddressConfirmation(chat);
      chat.revgas.customers.failNext('validation');

      const result = await chat.pick('address:ok');

      expect(result.state?.step).toBe('confirmAddress');
      expect(repliesText(result)).toContain(msg.registerFailed);
      expect(chat.events).toContainEqual(
        expect.objectContaining({ name: 'customer_registration', outcome: 'rejected' }),
      );
    });
  });

  describe('consulta de cliente e catálogo', () => {
    it('no_data na busca por telefone trata como cliente novo', async () => {
      const chat = setup();
      chat.revgas.customers.failNext('no_data');

      const greeting = await chat.say('oi');

      expect(chat.state?.step).toBe('askName');
      expect(repliesText(greeting)).toContain(msg.welcomeNew.split('\n')[0]);
    });

    it('server_error na busca por telefone responde indisponível', async () => {
      const chat = setup();
      chat.revgas.customers.failNext('server_error');

      const greeting = await chat.say('oi');

      expect(repliesText(greeting)).toContain(msg.unavailable);
    });
  });
});
