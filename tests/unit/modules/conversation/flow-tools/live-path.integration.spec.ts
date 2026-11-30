import type { PinoLogger } from 'nestjs-pino';
import { env } from 'src/config/env';
import type { RedisService } from 'src/infra/cache/redis.service';
import { createRevgasClient } from 'src/integrations/revgas/revgas.factory';
import type { AddressService } from 'src/modules/address/address.service';
import type { AiUsageRepository } from 'src/modules/assistant/ai-usage.repository';
import type { AssistantGateway } from 'src/modules/assistant/assistant.gateway';
import { CatalogRepository } from 'src/modules/catalog/catalog.repository';
import { runFlow } from 'src/modules/conversation/flow/flow';
import type { FlowInput, OrderState, StepResult } from 'src/modules/conversation/flow/flow.types';
import { msg } from 'src/modules/conversation/flow/messages/messages';
import { FlowToolsService } from 'src/modules/conversation/flow-tools/flow-tools';
import type { ConversationRepository } from 'src/modules/conversation/state/conversation.repository';
import { CustomerRepository } from 'src/modules/customer/customer.repository';
import type { HandoffService } from 'src/modules/handoff/handoff.service';
import type { KnowledgeService } from 'src/modules/knowledge/knowledge.service';
import type { BotEventsRepository } from 'src/modules/metrics/bot-events.repository';
import type { MetricEvent } from 'src/modules/metrics/contracts/metrics.types';
import type { SaleAttemptStatus } from 'src/modules/order/contracts/order.types';
import { OrderRepository } from 'src/modules/order/order.repository';
import { OrderService } from 'src/modules/order/order.service';
import type { SaleAttemptsRepository } from 'src/modules/order/sale-attempts/sale-attempts.repository';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PHONE = '5586988887777';
const CYCLE = '6f1c2b8e-4a1d-4c8e-9f3a-2b7d5e0c1a90';
const ESTABLISHMENT = 7;

type ErpReply = { status?: number; body?: unknown } | 'timeout';
type Route = ErpReply | ((request: { query: URLSearchParams; body: unknown }) => ErpReply);

const repliesText = (result: StepResult) => JSON.stringify(result.replies).replaceAll('\\n', '\n');

const page = (data: unknown[] | undefined) => ({
  ...(data ? { data } : {}),
  pagination: { page: 1, count: data?.length ?? 0, total_count: data?.length ?? 0 },
});

const PRODUCTS = [
  { id: 10, description: 'GLP 13KG', stock_quantity: 5 },
  { id: 11, description: 'ÁGUA MINERAL 20L', stock_quantity: 5 },
];
const DEALS = [
  { id: 1, product_id: 10, suggested_value: 110, minimum_value: 100, payment_type: 'PIX' },
  { id: 2, product_id: 10, suggested_value: 110, minimum_value: 100, payment_type: 'MONEY' },
  { id: 3, product_id: 11, suggested_value: 15, minimum_value: 10, payment_type: 'PIX' },
];
const CUSTOMER = {
  id: 77,
  name: 'FELIPE DUAN',
  cpf: '12345678909',
  phones: [PHONE],
  location: 'Rua das Flores',
  number: '120',
  neighborhood: 'Centro',
  city: 'Teresina',
  state_federation: 'PI',
};

function baseRoutes(): Record<string, Route> {
  return {
    'GET /products': { body: page(PRODUCTS) },
    'GET /deals': { body: page(DEALS) },
    'GET /establishments': { body: page([{ id: ESTABLISHMENT, ignore_stock_check: false }]) },
    'GET /customers': { body: page(undefined) },
  };
}

function setup(routes: Record<string, Route>) {
  const requests: Array<{ method: string; path: string; query: URLSearchParams; body: unknown }> =
    [];
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const path = url.pathname.replace('/v1', '');
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method, path, query: url.searchParams, body });
    const route = routes[`${method} ${path}`];
    if (!route) throw new Error(`rota não prevista no teste: ${method} ${path}`);
    const reply = typeof route === 'function' ? route({ query: url.searchParams, body }) : route;
    if (reply === 'timeout') throw new DOMException('timeout', 'TimeoutError');
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200 });
  });

  const revgas = createRevgasClient(
    {
      mode: 'live',
      baseUrl: 'https://api.test/v1',
      apiKey: 'chave-de-teste',
      establishmentId: ESTABLISHMENT,
      timeoutMs: 1000,
      minIntervalMs: 0,
    },
    { fetch: fetchMock as unknown as typeof fetch },
  );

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
      new OrderRepository(revgas, false),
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

  const requestsTo = (method: string, path: string) =>
    requests.filter(request => request.method === method && request.path === path);

  return {
    say,
    pick,
    requests,
    requestsTo,
    events,
    attempts,
    attempt,
    handoff,
    logger,
    get state() {
      return state;
    },
  };
}

async function reachAddressConfirmation(chat: ReturnType<typeof setup>) {
  await chat.say('oi');
  await chat.say('Maria da Silva');
  await chat.say('123.456.789-09');
  await chat.say('64000-000');
  await chat.say('120');
}

async function reachSummary(chat: ReturnType<typeof setup>) {
  await reachAddressConfirmation(chat);
  await chat.pick('address:ok');
  await chat.pick('product:10');
  await chat.pick('qty:2');
  await chat.pick('pay:PIX');
}

const original = {
  REVGAS_MODE: env.REVGAS_MODE,
  REVGAS_API_KEY: env.REVGAS_API_KEY,
  REVGAS_ESTABLISHMENT_ID: env.REVGAS_ESTABLISHMENT_ID,
  MVP_NOTICE: env.MVP_NOTICE,
};

beforeEach(() => {
  Object.assign(env, {
    REVGAS_MODE: 'live',
    REVGAS_API_KEY: 'chave-de-teste',
    REVGAS_ESTABLISHMENT_ID: ESTABLISHMENT,
    MVP_NOTICE: true,
  });
});

afterEach(() => {
  Object.assign(env, original);
});

describe('caminho live com fetch mockado', () => {
  describe('cliente novo, do "oi" à venda', () => {
    it('cadastra e vende com o payload esperado e confirma só com o número vindo do ERP', async () => {
      const chat = setup({
        ...baseRoutes(),
        'POST /customers': { status: 201, body: { id: 901, name: 'Maria da Silva' } },
        'POST /sales': { status: 201, body: { id: 45123, status: 'OPEN', total: 220 } },
      });

      const greeting = await chat.say('oi');
      expect(repliesText(greeting)).toContain(msg.welcomeNew.split('\n')[0]);
      expect(repliesText(greeting)).not.toContain('demonstração');
      expect(chat.requestsTo('GET', '/customers')[0].query.get('phone')).toBe(PHONE);
      expect(chat.requestsTo('GET', '/customers')[0].query.get('page_size')).toBe('100');

      await chat.say('Maria da Silva');
      await chat.say('123.456.789-09');
      await chat.say('64000-000');
      await chat.say('120');
      expect(chat.requestsTo('POST', '/customers')).toHaveLength(0);
      expect(chat.state?.step).toBe('confirmAddress');

      await chat.pick('address:ok');
      expect(chat.requestsTo('POST', '/customers')).toHaveLength(1);
      expect(chat.requestsTo('POST', '/customers')[0].body).toEqual({
        name: 'Maria da Silva',
        cpf: '12345678909',
        phones: [PHONE],
        location: 'Rua das Flores',
        number: '120',
        neighborhood: 'Centro',
        city: 'Teresina',
        state_federation: 'PI',
        postal_code: '64000000',
      });
      expect(chat.state?.customer.id).toBe(901);

      const products = await chat.pick('product:10');
      expect(products.state?.step).toBe('chooseQuantity');
      await chat.pick('qty:2');
      const payment = await chat.pick('pay:PIX');
      expect(payment.state?.step).toBe('summary');

      const done = await chat.pick('summary:confirm:1:6f1c2b8e');
      expect(chat.requestsTo('POST', '/sales')).toHaveLength(1);
      expect(chat.requestsTo('POST', '/sales')[0].body).toEqual({
        location: 'Rua das Flores',
        number: '120',
        neighborhood: 'Centro',
        city: 'Teresina',
        state_federation: 'PI',
        customer_id: 901,
        channel: 'WHATSAPP',
        origin: 'INTEGRATION',
        option: 'NORMAL',
        products: [{ product_id: 10, quantity: 2, value: 110, product_description: 'GLP 13KG' }],
        payments: [{ payment_type: 'PIX', value: 220 }],
        establishment_id: ESTABLISHMENT,
      });
      expect(done.saleId).toBe(45123);
      expect(done.state).toBeNull();
      expect(repliesText(done)).toContain('45123');
      expect(repliesText(done)).not.toContain('demonstração');
      expect(chat.attempt).toEqual({ status: 'registered', erpSaleId: 45123 });
      expect(chat.events).toContainEqual(
        expect.objectContaining({ name: 'customer_registration', outcome: 'created' }),
      );
      expect(chat.events).toContainEqual(
        expect.objectContaining({ name: 'sale', outcome: 'created', reason: 'direct' }),
      );
    });

    it('nunca consulta /payment-types e busca /deals uma vez só por carga do catálogo', async () => {
      const chat = setup({
        ...baseRoutes(),
        'POST /customers': { status: 201, body: { id: 901 } },
      });
      await reachSummary(chat);

      expect(chat.requestsTo('GET', '/payment-types')).toHaveLength(0);
      expect(chat.requestsTo('GET', '/deals')).toHaveLength(1);
      expect(chat.requestsTo('GET', '/products')).toHaveLength(1);
      expect(chat.requests.every(request => request.method !== 'PUT')).toBe(true);
    });

    it('lista só GLP e só as quatro formas, na ordem fixa', async () => {
      const chat = setup({
        ...baseRoutes(),
        'POST /customers': { status: 201, body: { id: 901 } },
      });
      await reachAddressConfirmation(chat);
      const products = await chat.pick('address:ok');
      expect(repliesText(products)).toContain('GLP 13KG');
      expect(repliesText(products)).not.toContain('ÁGUA');

      await chat.pick('product:10');
      const qty = await chat.pick('qty:1');
      const labels = JSON.stringify(qty.replies);
      expect(labels.indexOf('Dinheiro')).toBeGreaterThan(-1);
      expect(labels.indexOf('Dinheiro')).toBeLessThan(labels.indexOf('Pix'));
    });
  });

  describe('cliente existente', () => {
    it('reconhece pelo telefone, saúda pelo primeiro nome e usa o endereço do cadastro', async () => {
      const chat = setup({
        ...baseRoutes(),
        'GET /customers': { body: page([CUSTOMER]) },
        'GET /customers/77': { body: CUSTOMER },
        'GET /sales': { body: page([]) },
      });

      const challenge = await chat.say('oi');
      expect(repliesText(challenge)).not.toContain('Felipe');
      expect(repliesText(challenge)).not.toContain('Rua das Flores');
      const first = await chat.say('123.456.789-09');
      const text = repliesText(first);
      expect(text).toContain('Olá, Felipe!');
      expect(text).not.toContain('DUAN');
      expect(chat.requestsTo('GET', '/customers/77')).toHaveLength(1);
      expect(chat.requestsTo('POST', '/customers')).toHaveLength(0);
    });
  });

  describe('falha no cadastro', () => {
    it('5xx no POST /customers: mensagem de falha, sem venda, sem cadastro fingido e com métrica', async () => {
      const chat = setup({
        ...baseRoutes(),
        'POST /customers': { status: 503, body: { message: 'indisponível' } },
      });
      await reachAddressConfirmation(chat);
      const result = await chat.pick('address:ok');

      expect(repliesText(result)).toContain(msg.unavailable);
      expect(chat.state?.step).toBe('confirmAddress');
      expect(chat.state?.customer.id).toBeUndefined();
      expect(chat.requestsTo('POST', '/sales')).toHaveLength(0);
      expect(chat.events).toContainEqual(
        expect.objectContaining({
          name: 'customer_registration',
          outcome: 'failed',
          reason: 'unknown_outcome',
        }),
      );
      expect(chat.logger.warn).toHaveBeenCalled();
    });

    it('timeout no POST /customers: mesma resposta, sem repetir o POST sozinho', async () => {
      const chat = setup({ ...baseRoutes(), 'POST /customers': 'timeout' });
      await reachAddressConfirmation(chat);
      const result = await chat.pick('address:ok');

      expect(repliesText(result)).toContain(msg.unavailable);
      expect(chat.requestsTo('POST', '/customers')).toHaveLength(1);
      expect(chat.events).toContainEqual(
        expect.objectContaining({ name: 'customer_registration', outcome: 'failed' }),
      );
    });

    it('422 no POST /customers: oferece corrigir ou atendente, sem afirmar cadastro, com métrica rejected', async () => {
      const chat = setup({
        ...baseRoutes(),
        'POST /customers': { status: 422, body: { message: 'Dados inválidos' } },
      });
      await reachAddressConfirmation(chat);
      const result = await chat.pick('address:ok');

      expect(result.state?.step).toBe('confirmAddress');
      expect(repliesText(result)).toContain(msg.registerFailed);
      expect(chat.events).toContainEqual(
        expect.objectContaining({ name: 'customer_registration', outcome: 'rejected' }),
      );
    });

    it('CPF já cadastrado (409): handoff neutro, sem seguir com o pedido', async () => {
      const chat = setup({
        ...baseRoutes(),
        'POST /customers': { status: 409, body: { message: 'CPF já cadastrado' } },
      });
      await reachAddressConfirmation(chat);
      const result = await chat.pick('address:ok');

      expect(result.state).toBeNull();
      expect(repliesText(result)).toContain(msg.identityHandoff);
      expect(chat.requestsTo('POST', '/sales')).toHaveLength(0);
      expect(chat.events).toContainEqual(
        expect.objectContaining({ name: 'customer_registration', outcome: 'duplicate' }),
      );
    });
  });

  describe('falha na venda', () => {
    const confirm = async (route: ErpReply) => {
      const chat = setup({
        ...baseRoutes(),
        'POST /customers': { status: 201, body: { id: 901 } },
        'POST /sales': route,
      });
      await reachSummary(chat);
      const result = await chat.pick('summary:confirm:1:6f1c2b8e');
      return { chat, result };
    };

    it.each([
      ['5xx', { status: 500, body: { message: 'erro' } }],
      ['timeout', 'timeout' as const],
      ['2xx sem id', { status: 200, body: { ok: true } }],
    ])(
      '%s: resultado incerto, handoff, sem número de pedido e sem repetir o POST',
      async (_name, route) => {
        const { chat, result } = await confirm(route);

        expect(result.saleId).toBeUndefined();
        expect(repliesText(result)).toContain(msg.saleUncertain);
        expect(repliesText(result)).not.toContain('registrado na revenda');
        expect(chat.handoff.requestHandoff).toHaveBeenCalledWith(
          expect.objectContaining({ reason: 'sale_uncertain' }),
        );
        expect(chat.attempt.status).toBe('uncertain');
        expect(chat.events).toContainEqual(
          expect.objectContaining({ name: 'sale', outcome: 'failed' }),
        );
        expect(chat.events).toContainEqual(
          expect.objectContaining({ name: 'sale_outcome_unknown', isSimulated: false }),
        );

        await chat.say('oi');
        expect(chat.requestsTo('POST', '/sales')).toHaveLength(1);
      },
    );

    it('422: venda recusada, handoff de recusa e nenhum número de pedido', async () => {
      const { chat, result } = await confirm({
        status: 422,
        body: { message: 'Produto sem estoque' },
      });

      expect(result.saleId).toBeUndefined();
      expect(repliesText(result)).toContain(msg.saleRejected);
      expect(repliesText(result)).not.toContain('registrado na revenda');
      expect(chat.attempt.status).toBe('rejected');
      expect(chat.events).toContainEqual(
        expect.objectContaining({ name: 'sale', outcome: 'rejected' }),
      );
    });

    it('403: falha definitiva, oferece tentar de novo ou atendente, sem número', async () => {
      const { chat, result } = await confirm({ status: 403, body: { message: 'sem permissão' } });

      expect(result.saleId).toBeUndefined();
      expect(result.state?.step).toBe('saleFailed');
      expect(repliesText(result)).toContain(msg.saleFailed);
      expect(chat.attempt.status).toBe('failed');
    });

    it('tentar de novo depois de falha definitiva só confirma pedido que existe no ERP, com o id dele', async () => {
      let created = false;
      const chat = setup({
        ...baseRoutes(),
        'POST /customers': { status: 201, body: { id: 901 } },
        'POST /sales': () => {
          created = true;
          return { status: 403, body: { message: 'sem permissão' } };
        },
        'GET /sales': () => ({
          body: page(
            created
              ? [
                  {
                    id: 99001,
                    status: 'OPEN',
                    channel: 'WHATSAPP',
                    customer_id: 901,
                    total: 220,
                    created_at: new Date().toISOString(),
                    products: [{ product_id: 10, quantity: 2, value: 110 }],
                  },
                ]
              : [],
          ),
        }),
      });
      await reachSummary(chat);
      await chat.pick('summary:confirm:1:6f1c2b8e');
      expect(chat.state?.step).toBe('saleFailed');

      const retry = await chat.pick('retry:sale');
      expect(retry.saleId).toBe(99001);
      expect(repliesText(retry)).toContain('99001');
      expect(chat.requestsTo('POST', '/sales')).toHaveLength(1);
    });
  });

  describe('lista vazia sem o campo data', () => {
    const known = (sales: Route) =>
      setup({
        ...baseRoutes(),
        'GET /customers': { body: page([CUSTOMER]) },
        'GET /customers/77': { body: CUSTOMER },
        'GET /sales': sales,
      });

    it('telefone sem cadastro com resposta sem data leva ao pedido de nome', async () => {
      const chat = setup(baseRoutes());

      const greeting = await chat.say('oi');

      expect(chat.state?.step).toBe('askName');
      expect(repliesText(greeting)).toContain(msg.welcomeNew.split('\n')[0]);
      expect(repliesText(greeting)).not.toContain(msg.unavailable);
    });

    it('cliente cadastrado sem venda com resposta sem data é saudado normalmente', async () => {
      const chat = known({ body: page(undefined) });

      await chat.say('oi');
      const welcome = await chat.say('123.456.789-09');

      expect(repliesText(welcome)).toContain('Olá, Felipe!');
      expect(repliesText(welcome)).not.toContain(msg.unavailable);
      expect(chat.requestsTo('GET', '/sales')).toHaveLength(1);
    });

    it('pergunta pelo pedido sem venda recente com resposta sem data responde que não há pedido', async () => {
      const chat = known({ body: page(undefined) });
      await chat.say('oi');
      await chat.say('123.456.789-09');

      const answer = await chat.say('cadê meu pedido?');

      expect(repliesText(answer)).toContain(msg.noRecentOrderForPhone);
      expect(repliesText(answer)).not.toContain(msg.unavailable);
    });

    const failedSale = async () => {
      const chat = setup({
        ...baseRoutes(),
        'POST /customers': { status: 201, body: { id: 901 } },
        'POST /sales': { status: 403, body: { message: 'sem permissão' } },
        'GET /sales': { body: page(undefined) },
      });
      await reachSummary(chat);
      await chat.pick('summary:confirm:1:6f1c2b8e');
      expect(chat.state?.step).toBe('saleFailed');
      return chat;
    };

    it('tentar de novo depois de falha com resposta sem data reenvia pela tentativa durável', async () => {
      const chat = await failedSale();

      const retry = await chat.pick('retry:sale');

      expect(repliesText(retry)).not.toContain(msg.unavailable);
      expect(retry.saleId).toBeUndefined();
      expect(chat.requestsTo('GET', '/sales')).toHaveLength(1);
      expect(chat.requestsTo('POST', '/sales')).toHaveLength(2);
      expect(chat.attempts.begin).toHaveBeenCalledTimes(2);
    });

    it('cancelar depois de falha com resposta sem data cancela sem venda', async () => {
      const chat = await failedSale();

      const cancel = await chat.say('cancelar');

      expect(repliesText(cancel)).toContain(msg.cancelled);
      expect(cancel.saleId).toBeUndefined();
      expect(chat.requestsTo('GET', '/sales')).toHaveLength(1);
      expect(chat.requestsTo('POST', '/sales')).toHaveLength(1);
    });
  });

  describe('modo live não usa simulação', () => {
    it('o cliente RevGás é HTTP e nenhuma resposta fala em demonstração', async () => {
      const chat = setup({
        ...baseRoutes(),
        'POST /customers': { status: 201, body: { id: 901 } },
        'POST /sales': { status: 201, body: { id: 5, status: 'OPEN' } },
      });
      await reachSummary(chat);
      const summary = await chat.pick('summary:confirm:1:6f1c2b8e');

      expect(repliesText(summary)).not.toContain(msg.demoSaleCreated(5, 220));
      expect(repliesText(summary)).not.toMatch(/demonstra/i);
      expect(chat.requests.length).toBeGreaterThan(0);
      expect(chat.requests.every(request => ['GET', 'POST'].includes(request.method))).toBe(true);
    });
  });
});
