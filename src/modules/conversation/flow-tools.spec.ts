import type { PinoLogger } from 'nestjs-pino';
import { env } from 'src/config/env';
import { RevgasUnknownOutcomeError } from 'src/core/erros/revgas/revgas.errors';
import { mockOf } from 'src/testing/mock-of';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AddressService } from '../address/address.service';
import type { AiUsageRepository } from '../assistant/ai-usage.repository';
import type { AssistantService } from '../assistant/assistant.service';
import type { CatalogRepository } from '../catalog/catalog.repository';
import { CpfTakenError, CustomerRejectedError } from '../customer/contracts/customer.types';
import type { CustomerRepository } from '../customer/customer.repository';
import type { HandoffService } from '../handoff/handoff.service';
import type { KnowledgeService } from '../knowledge/knowledge.service';
import type { BotEventsRepository } from '../metrics/bot-events.repository';
import type { MetricEvent } from '../metrics/contracts/metrics.types';
import type { OrderService } from '../order/order.service';
import type { ConversationRepository } from './conversation.repository';
import { customerSegmentOf } from './flow/customer-segment';
import { FlowToolsService } from './flow-tools';

const PHONE = '5586999991234';
const CYCLE = '6f1c2b8e-4a1d-4c8e-9f3a-2b7d5e0c1a90';

function setup() {
  const customers = mockOf<CustomerRepository>()({
    findAllByPhone: vi.fn(async () => []),
    create: vi.fn(),
    history: vi.fn(),
  });
  const catalog = mockOf<CatalogRepository>()({
    listProducts: vi.fn(async () => []),
    listPaymentOptions: vi.fn(),
    quote: vi.fn(),
    basePrices: vi.fn(async () => [
      { product: { id: 1, name: 'P13' }, minPrice: 105, varies: true },
    ]),
  });
  const orders = mockOf<OrderService>()({
    createSale: vi.fn(async () => 7),
    findRecentSale: vi.fn(async () => null),
    attemptStatus: vi.fn(async () => null),
    markAttemptStale: vi.fn(async () => undefined),
  });
  const addresses = mockOf<AddressService>()({
    fromCep: vi.fn(async () => null),
    fromText: vi.fn(async () => null),
  });
  const assistant = mockOf<AssistantService>()({
    interpret: vi.fn(async () => null),
    readName: vi.fn(async () => ({ name: 'Ana Souza', isPersonName: true })),
  });
  const conversations = mockOf<ConversationRepository>()({
    verifiedCustomer: vi.fn(async () => 1),
    markVerified: vi.fn(async () => undefined),
    registerCpfMismatch: vi.fn(async () => 2),
    isBlocked: vi.fn(async () => false),
    registerMisunderstood: vi.fn(async () => 2),
    resetMisunderstood: vi.fn(async () => undefined),
    registerOffense: vi.fn(async () => 3),
  });
  const knowledge = mockOf<KnowledgeService>()({
    answerQuestion: vi.fn(async () => ({ kind: 'answered' as const, text: 'ok', sources: ['a'] })),
    topics: vi.fn(async () => ['Troco']),
  });
  const aiUsage = mockOf<AiUsageRepository>()({ consume: vi.fn(async () => true) });
  const events = mockOf<BotEventsRepository>()({ record: vi.fn() });
  const logger = mockOf<PinoLogger>()({ setContext: vi.fn(), warn: vi.fn(), error: vi.fn() });
  const handoff = mockOf<HandoffService>()({
    requestHandoff: vi.fn(async () => ({
      status: 'queued' as const,
      open: true,
      nextOpening: null,
    })),
    serviceHours: vi.fn(() => ({ open: true, nextOpening: null, windows: [] })),
  });
  const service = new FlowToolsService(
    customers,
    catalog,
    orders,
    addresses,
    assistant,
    conversations,
    handoff,
    knowledge,
    aiUsage,
    logger,
    events,
  );
  return {
    service,
    events,
    customers,
    catalog,
    orders,
    addresses,
    assistant,
    conversations,
    handoff,
    knowledge,
    aiUsage,
    logger,
  };
}

describe('FlowToolsService.forPhone', () => {
  it('liga requestHandoff e serviceHours ao HandoffService', async () => {
    const { service, handoff } = setup();
    const tools = service.forPhone(PHONE, async () => undefined);
    const request = { phone: '5586999991234', reason: 'customer_request' as const, summary: null };
    await expect(tools.requestHandoff(request)).resolves.toMatchObject({ status: 'queued' });
    await expect(tools.serviceHours()).resolves.toMatchObject({ open: true });
    expect(handoff.requestHandoff).toHaveBeenCalledWith(request);
    expect(handoff.serviceHours).toHaveBeenCalledOnce();
  });

  it('delega cada ferramenta ao repositório ou serviço correspondente', async () => {
    const { service, customers, catalog, orders, addresses } = setup();
    const tools = service.forPhone(PHONE, async () => undefined, CYCLE);
    const customer = { id: 1, tagId: null };

    await tools.findCustomers('5586999991234');
    await tools.listProducts(customer);
    await tools.quote(customer, 3, 'PIX', 2);
    await tools.addressFromCep('64000000');
    await tools.addressFromText('rua x');
    await expect(tools.createSale({} as never, { segment: 'recurring' })).resolves.toBe(7);
    await tools.findRecentSale({} as never, new Date());

    expect(customers.findAllByPhone).toHaveBeenCalledWith('5586999991234');
    expect(catalog.quote).toHaveBeenCalledWith(customer, 3, 'PIX', 2);
    expect(addresses.fromCep).toHaveBeenCalledWith('64000000');
    expect(addresses.fromText).toHaveBeenCalledWith('rua x');
    expect(orders.findRecentSale).toHaveBeenCalledOnce();
  });

  it('ferramentas de identidade delegam ao repositório da conversa', async () => {
    const { service, conversations } = setup();
    const tools = service.forPhone(PHONE, async () => undefined);
    const phone = '5586999991234';

    await expect(tools.verifiedCustomer(phone)).resolves.toBe(1);
    await tools.markVerified(phone, 1);
    await expect(tools.registerCpfMismatch(phone)).resolves.toBe(2);
    await expect(tools.isBlocked(phone)).resolves.toBe(false);

    expect(conversations.verifiedCustomer).toHaveBeenCalledWith(phone);
    expect(conversations.markVerified).toHaveBeenCalledWith(phone, 1);
    expect(conversations.registerCpfMismatch).toHaveBeenCalledWith(phone);
    expect(conversations.isBlocked).toHaveBeenCalledWith(phone);
  });

  it('interpret delega ao assistente com os mesmos argumentos', async () => {
    const { service, assistant } = setup();
    const tools = service.forPhone(PHONE, async () => undefined);
    const context = { products: ['Botijão P13'], payments: [{ type: 'PIX', label: 'Pix' }] };

    await tools.interpret('2 botijões', context);

    expect(assistant.interpret).toHaveBeenCalledWith('2 botijões', context);
  });

  it('checkpoint grava pelo save recebido e now devolve uma data', async () => {
    const { service } = setup();
    const save = vi.fn(async () => undefined);
    const tools = service.forPhone(PHONE, save);

    await tools.checkpoint({ step: 'askName', customer: {} });

    expect(save).toHaveBeenCalledWith({ step: 'askName', customer: {} });
    expect(tools.now()).toBeInstanceOf(Date);
  });

  it('expõe o telefone e liga contadores e preço base ao telefone da conversa', async () => {
    const { service, conversations, catalog } = setup();
    const tools = service.forPhone(PHONE, async () => undefined);

    expect(tools.phone).toBe(PHONE);
    await expect(tools.registerMisunderstood()).resolves.toBe(2);
    await tools.resetMisunderstood();
    await expect(tools.registerOffense()).resolves.toBe(3);
    await expect(tools.basePrices()).resolves.toHaveLength(1);

    expect(conversations.registerMisunderstood).toHaveBeenCalledWith(PHONE);
    expect(conversations.resetMisunderstood).toHaveBeenCalledWith(PHONE);
    expect(conversations.registerOffense).toHaveBeenCalledWith(PHONE);
    expect(catalog.basePrices).toHaveBeenCalledOnce();
  });

  it('basePrices com falha loga a causa e propaga o erro', async () => {
    const { service, catalog, logger } = setup();
    catalog.basePrices.mockRejectedValueOnce(new TypeError('API fora'));
    const tools = service.forPhone(PHONE, async () => undefined);

    await expect(tools.basePrices()).rejects.toThrow('API fora');

    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      { component: 'catalog', error: 'TypeError' },
      'Falha ao consultar preços',
    );
  });

  it('interpret consome 1 e, dentro do limite, chama o assistente', async () => {
    const { service, aiUsage, assistant } = setup();
    const tools = service.forPhone(PHONE, async () => undefined);

    await tools.interpret('x', { products: [], payments: [] });

    expect(aiUsage.consume).toHaveBeenCalledWith(PHONE, 1);
    expect(assistant.interpret).toHaveBeenCalledOnce();
  });

  it('interpret acima do limite devolve null sem chamar o assistente e avisa sem o telefone cru', async () => {
    const { service, aiUsage, assistant, logger } = setup();
    aiUsage.consume.mockResolvedValueOnce(false);
    const tools = service.forPhone(PHONE, async () => undefined);

    await expect(tools.interpret('x', { products: [], payments: [] })).resolves.toBeNull();

    expect(assistant.interpret).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(PHONE);
  });

  it('knowledgeTopics lê os assuntos da base sem gastar o limite de IA', async () => {
    const { service, aiUsage, knowledge } = setup();
    const tools = service.forPhone(PHONE, async () => undefined);

    await expect(tools.knowledgeTopics()).resolves.toEqual(['Troco']);
    expect(knowledge.topics).toHaveBeenCalledOnce();
    expect(aiUsage.consume).not.toHaveBeenCalled();
  });

  it('readName consome 1 e, dentro do limite, chama o assistente', async () => {
    const { service, aiUsage, assistant } = setup();
    const tools = service.forPhone(PHONE, async () => undefined);

    await expect(tools.readName('sou a Ana Souza')).resolves.toEqual({
      name: 'Ana Souza',
      isPersonName: true,
    });

    expect(aiUsage.consume).toHaveBeenCalledWith(PHONE, 1);
    expect(assistant.readName).toHaveBeenCalledWith('sou a Ana Souza');
  });

  it('readName acima do limite devolve null sem chamar o assistente', async () => {
    const { service, aiUsage, assistant } = setup();
    aiUsage.consume.mockResolvedValueOnce(false);
    const tools = service.forPhone(PHONE, async () => undefined);

    await expect(tools.readName('Ana Souza')).resolves.toBeNull();
    expect(assistant.readName).not.toHaveBeenCalled();
  });

  it('addressFromText consome 1 e, dentro do limite, delega ao AddressService', async () => {
    const { service, aiUsage, addresses } = setup();
    const tools = service.forPhone(PHONE, async () => undefined);

    await tools.addressFromText('rua x, 10');

    expect(aiUsage.consume).toHaveBeenCalledWith(PHONE, 1);
    expect(addresses.fromText).toHaveBeenCalledWith('rua x, 10');
  });

  it('addressFromText acima do limite devolve null sem chamar o AddressService', async () => {
    const { service, aiUsage, addresses, logger } = setup();
    aiUsage.consume.mockResolvedValueOnce(false);
    const tools = service.forPhone(PHONE, async () => undefined);

    await expect(tools.addressFromText('rua x, 10')).resolves.toBeNull();

    expect(addresses.fromText).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(PHONE);
  });

  it('answerQuestion consome 2 e delega ao KnowledgeService', async () => {
    const { service, aiUsage, knowledge } = setup();
    const tools = service.forPhone(PHONE, async () => undefined);

    await expect(tools.answerQuestion('vocês entregam?')).resolves.toMatchObject({
      kind: 'answered',
    });

    expect(aiUsage.consume).toHaveBeenCalledWith(PHONE, 2);
    expect(knowledge.answerQuestion).toHaveBeenCalledWith('vocês entregam?');
  });

  it('answerQuestion acima do limite devolve unavailable sem chamar o KnowledgeService', async () => {
    const { service, aiUsage, knowledge } = setup();
    aiUsage.consume.mockResolvedValueOnce(false);
    const tools = service.forPhone(PHONE, async () => undefined);

    await expect(tools.answerQuestion('x')).resolves.toEqual({
      kind: 'unknown',
      reason: 'unavailable',
    });
    expect(knowledge.answerQuestion).not.toHaveBeenCalled();
  });
});

const saleOrder = {
  customerId: 1,
  address: { street: 'Rua A', number: '1', neighborhood: 'Centro', city: 'Teresina', state: 'PI' },
  productId: 1,
  productName: 'P13',
  quantity: 1,
  unitPrice: 100,
  paymentType: 'PIX',
  total: 100,
};

describe('FlowToolsService métricas', () => {
  it('createSale delega ao OrderService com o ciclo e o track da conversa', async () => {
    const { service, events, orders } = setup();
    orders.createSale.mockImplementationOnce((async (
      _order: unknown,
      _attempt: unknown,
      track: (event: MetricEvent) => void,
    ) => {
      track({ name: 'sale', outcome: 'created', reason: 'direct' });
      return 7;
    }) as never);
    const tools = service.forPhone(PHONE, async () => undefined, 'cycle');

    await expect(tools.createSale(saleOrder, { segment: 'recurring' })).resolves.toBe(7);

    expect(orders.createSale).toHaveBeenCalledExactlyOnceWith(
      saleOrder,
      { cycleId: 'cycle', segment: 'recurring' },
      expect.any(Function),
    );
    expect(events.record).toHaveBeenCalledWith({
      name: 'sale',
      cycleId: 'cycle',
      outcome: 'created',
      reason: 'direct',
    });
    expect(events.record).toHaveBeenLastCalledWith({
      name: 'conversation_resolved',
      cycleId: 'cycle',
      outcome: 'registered',
    });
    expect(events.record).toHaveBeenCalledTimes(2);
  });

  it('findRecentSale, saleAttemptStatus e markAttemptStale delegam com o ciclo e o track da conversa', async () => {
    const { service, events, orders } = setup();
    orders.findRecentSale.mockImplementationOnce((async (
      _order: unknown,
      _since: unknown,
      track: (event: MetricEvent) => void,
    ) => {
      track({ name: 'sale', outcome: 'created', reason: 'recovered' });
      return 8;
    }) as never);
    orders.attemptStatus.mockResolvedValueOnce('uncertain' as never);
    const tools = service.forPhone(PHONE, async () => undefined, CYCLE);
    const since = new Date();

    await expect(tools.findRecentSale(saleOrder, since)).resolves.toBe(8);
    await expect(tools.saleAttemptStatus()).resolves.toBe('uncertain');
    await tools.markAttemptStale();

    expect(orders.findRecentSale).toHaveBeenCalledExactlyOnceWith(
      saleOrder,
      since,
      expect.any(Function),
    );
    expect(orders.attemptStatus).toHaveBeenCalledExactlyOnceWith(CYCLE);
    expect(orders.markAttemptStale).toHaveBeenCalledExactlyOnceWith(CYCLE, expect.any(Function));
    expect(events.record).toHaveBeenCalledWith({
      name: 'sale',
      cycleId: CYCLE,
      outcome: 'created',
      reason: 'recovered',
    });
    expect(events.record).toHaveBeenLastCalledWith({
      name: 'conversation_resolved',
      cycleId: CYCLE,
      outcome: 'registered',
    });
  });

  it('sem ciclo delega com o ciclo ausente', async () => {
    const { service, orders } = setup();
    const tools = service.forPhone(PHONE, async () => undefined);

    await tools.createSale(saleOrder, { segment: 'recurring' });
    await tools.saleAttemptStatus();
    await tools.markAttemptStale();

    expect(orders.createSale).toHaveBeenCalledWith(
      saleOrder,
      { cycleId: undefined, segment: 'recurring' },
      expect.any(Function),
    );
    expect(orders.attemptStatus).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(orders.markAttemptStale).toHaveBeenCalledExactlyOnceWith(
      undefined,
      expect.any(Function),
    );
  });

  it('createCustomer grava a métrica de cadastro sem dados do cliente', async () => {
    const { service, events, customers, logger } = setup();
    const tools = service.forPhone(PHONE, async () => undefined, CYCLE);
    const input = {
      phone: PHONE,
      name: 'Ana Souza',
      cpf: '12345678909',
      address: {
        street: 'Rua A',
        number: '1',
        neighborhood: 'Centro',
        city: 'Teresina',
        state: 'PI',
      },
    };
    customers.create.mockResolvedValueOnce({ id: 9, name: 'Ana Souza', cpf: null, tagId: null });
    await expect(tools.createCustomer(input)).resolves.toMatchObject({ id: 9 });
    expect(events.record).toHaveBeenCalledWith({
      name: 'customer_registration',
      cycleId: CYCLE,
      outcome: 'created',
    });

    const cases: Array<[Error, string, string | undefined]> = [
      [new CpfTakenError('segredo'), 'duplicate', undefined],
      [new CustomerRejectedError('segredo'), 'rejected', undefined],
      [new RevgasUnknownOutcomeError('segredo', 'timeout'), 'failed', 'unknown_outcome'],
      [new Error('segredo'), 'failed', 'unexpected'],
    ];
    for (const [error, outcome, reason] of cases) {
      customers.create.mockRejectedValueOnce(error);
      await expect(tools.createCustomer(input)).rejects.toBe(error);
      expect(events.record).toHaveBeenCalledWith({
        name: 'customer_registration',
        cycleId: CYCLE,
        outcome,
        ...(reason ? { reason } : {}),
      });
    }
    const logged = JSON.stringify([events.record.mock.calls, logger.warn.mock.calls]);
    expect(logged).not.toContain('12345678909');
    expect(logged).not.toContain('Ana');
    expect(logged).not.toContain(PHONE);
    expect(logged).not.toContain('segredo');
  });

  it('registra CPF, ofertas, handoff, RAG e uso de IA', async () => {
    const { service, events, conversations, aiUsage, knowledge } = setup();
    const tools = service.forPhone(PHONE, async () => undefined);
    conversations.registerCpfMismatch.mockResolvedValueOnce(3);
    conversations.isBlocked.mockResolvedValueOnce(true);
    conversations.registerMisunderstood.mockResolvedValueOnce(3);
    await expect(tools.registerCpfMismatch(PHONE)).resolves.toBe(3);
    await expect(tools.isBlocked(PHONE)).resolves.toBe(true);
    await tools.registerMisunderstood();
    await tools.registerOffense();
    await tools.requestHandoff({ phone: PHONE, reason: 'customer_request', summary: null });
    await tools.answerQuestion('pergunta');
    aiUsage.consume.mockResolvedValueOnce(false);
    await tools.answerQuestion('pergunta');
    knowledge.answerQuestion.mockResolvedValueOnce({
      kind: 'unknown',
      reason: 'no_match',
    } as never);
    await tools.answerQuestion('pergunta');
    for (const event of [
      { name: 'cpf', outcome: 'mismatch', amount: 3 },
      { name: 'cpf', outcome: 'blocked', amount: 3 },
      { name: 'cpf', outcome: 'blocked_hit', amount: 3 },
      { name: 'handoff_offered', reason: 'stuck' },
      { name: 'handoff_offered', reason: 'offense' },
      { name: 'handoff', reason: 'customer_request', outcome: 'queued' },
      { name: 'rag', outcome: 'answered', durationMs: expect.any(Number) },
      { name: 'rag', outcome: 'unknown', reason: 'unavailable', durationMs: expect.any(Number) },
      { name: 'rag', outcome: 'unknown', reason: 'no_match', durationMs: expect.any(Number) },
      { name: 'ai_call', outcome: 'allowed', reason: 'question', amount: 2 },
      { name: 'ai_call', outcome: 'limited', reason: 'question', amount: 2 },
    ])
      expect(events.record).toHaveBeenCalledWith(expect.objectContaining(event));
  });

  it('order_cancelled herda o ciclo como os demais eventos do fluxo', () => {
    const { service, events } = setup();
    service.forPhone(PHONE, async () => undefined, 'cycle').track({ name: 'order_cancelled' });
    expect(events.record).toHaveBeenCalledWith({ name: 'order_cancelled', cycleId: 'cycle' });
    expect(events.record).toHaveBeenLastCalledWith({
      name: 'conversation_resolved',
      cycleId: 'cycle',
      outcome: 'cancelled',
    });
  });
});

it('registra resultado de consulta de pedido e mantém o valor', async () => {
  const { service, events, orders } = setup();
  const status = { saleId: 7, status: 'DELIVERED' };
  Object.assign(orders, {
    latestOrderStatus: vi.fn().mockResolvedValueOnce(status).mockResolvedValueOnce(null),
  });
  const tools = service.forPhone(PHONE, async () => undefined);
  await expect(tools.latestOrderStatus(1, new Date())).resolves.toBe(status);
  await expect(tools.latestOrderStatus(1, new Date())).resolves.toBeNull();
  expect(events.record).toHaveBeenCalledWith(
    expect.objectContaining({ name: 'order_status', outcome: 'found' }),
  );
  expect(events.record).toHaveBeenCalledWith(
    expect.objectContaining({ name: 'order_status', outcome: 'none' }),
  );
});

it('identifica o custo de cada chamada de IA', async () => {
  const { service, events } = setup();
  const tools = service.forPhone(PHONE, async () => undefined);
  await tools.interpret('oi', { products: [], payments: [] });
  await tools.readName('Ana');
  await tools.addressFromText('rua');
  await tools.answerQuestion('pergunta');
  for (const [reason, amount] of [
    ['interpret', 1],
    ['read_name', 1],
    ['address', 1],
    ['question', 2],
  ]) {
    expect(events.record).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'ai_call', outcome: 'allowed', reason, amount }),
    );
  }
});

const revgasEnv = {
  REVGAS_MODE: env.REVGAS_MODE,
  REVGAS_API_KEY: env.REVGAS_API_KEY,
  REVGAS_ESTABLISHMENT_ID: env.REVGAS_ESTABLISHMENT_ID,
};

describe('FlowToolsService tentativa de venda', () => {
  afterEach(() => {
    Object.assign(env, revgasEnv);
  });

  const createSale = () => {
    const ctx = setup();
    const tools = ctx.service.forPhone(PHONE, async () => undefined, CYCLE);
    return { ...ctx, tools };
  };

  it('mvpNotice vem de MVP_NOTICE e demo continua sendo venda simulada', () => {
    const original = env.MVP_NOTICE;
    try {
      for (const [mode, notice] of [
        ['live', true],
        ['live', false],
        ['hybrid', true],
        ['hybrid', false],
      ] as const) {
        Object.assign(env, {
          REVGAS_MODE: mode,
          REVGAS_API_KEY: 'chave-de-teste',
          REVGAS_ESTABLISHMENT_ID: 1,
          MVP_NOTICE: notice,
        });
        const { tools } = createSale();
        expect(tools.mvpNotice).toBe(notice);
        expect(tools.demo).toBe(mode !== 'live');
      }
    } finally {
      Object.assign(env, { MVP_NOTICE: original });
    }
  });

  it('cliente sem histórico carregado conta como novo', async () => {
    const { orders, tools } = createSale();
    const segment = customerSegmentOf({ step: 'summary', customer: {} });

    await tools.createSale(saleOrder, { segment });

    expect(orders.createSale).toHaveBeenCalledWith(
      saleOrder,
      expect.objectContaining({ segment: 'new' }),
      expect.any(Function),
    );
  });
});
