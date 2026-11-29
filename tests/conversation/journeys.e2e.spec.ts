import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type Redis from 'ioredis';
import {
  RevgasUnknownOutcomeError,
  RevgasValidationError,
} from 'src/core/erros/revgas/revgas.errors';
import { REDIS } from 'src/infra/cache/redis.client';
import { DRIZZLE } from 'src/infra/database/drizzle-client';
import type * as schema from 'src/infra/database/schemas';
import { saleAttempts } from 'src/infra/database/schemas';
import { CHATWOOT_CLIENT } from 'src/integrations/chatwoot/chatwoot.client';
import type { FakeChatwootClient } from 'src/integrations/chatwoot/fake-chatwoot.client';
import {
  agentMessageWebhook,
  resolvedWebhook,
  signedHeaders,
} from 'src/integrations/chatwoot/testing/webhook.testing';
import { FakeRevgasClient } from 'src/integrations/revgas/fake-revgas.client';
import { REVGAS_CLIENT } from 'src/integrations/revgas/revgas.client';
import type { FakeViacepClient } from 'src/integrations/viacep/fake-viacep.client';
import { VIACEP_CLIENT } from 'src/integrations/viacep/viacep.client';
import type { FakeWhatsappClient } from 'src/integrations/whatsapp/fake-whatsapp.client';
import { WHATSAPP_CLIENT } from 'src/integrations/whatsapp/whatsapp.client';
import {
  IDENTITY_PREFIX,
  LOCK_PREFIX,
  ORDER_PREFIX,
} from 'src/modules/conversation/conversation.repository';
import { msg } from 'src/modules/conversation/flow/messages';
import type { HandoffState } from 'src/modules/handoff/contracts/handoff.types';
import {
  CONTACT_PREFIX,
  DESK_EVENT_PREFIX,
  HANDOFF_PREFIX,
  THREAD_PREFIX,
} from 'src/modules/handoff/handoff.repository';
import supertest from 'supertest';
import { createApp } from '../setup-e2e';
import { ConversationDriver } from '../support/conversation-driver';

const DESK_SECRET = 'e2e-chatwoot-webhook-secret';
const DESK_PATH = '/webhooks/chatwoot';
const CEP = '64000000';
const CPF = '529.982.247-25';
const NAME = 'Joao Pereira Lima';

describe('Jornadas longas e fora de ordem (e2e)', { timeout: 60000 }, () => {
  let app: NestFastifyApplication;
  let request: ReturnType<typeof supertest>;
  let whatsapp: FakeWhatsappClient;
  let chatwoot: FakeChatwootClient;
  let revgas: FakeRevgasClient;
  let redis: Redis;
  let db: NodePgDatabase<typeof schema>;
  const drivers: ConversationDriver[] = [];
  const deskMessageIds: number[] = [];

  const newDriver = () => {
    const phone = `55869${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
    const driver = new ConversationDriver(app, phone);
    drivers.push(driver);
    return driver;
  };

  const postDesk = (payload: unknown) => {
    const raw = JSON.stringify(payload);
    return request
      .post(DESK_PATH)
      .set('Content-Type', 'application/json')
      .set(signedHeaders(raw, DESK_SECRET))
      .send(raw)
      .expect(200);
  };

  const newDeskMessageId = () => {
    const id = Math.floor(1_000_000 + Math.random() * 8_999_999);
    deskMessageIds.push(id);
    return id;
  };

  const handoffOf = async (phone: string) => {
    const raw = await redis.get(`${HANDOFF_PREFIX}:${phone}`);
    return raw === null ? null : (JSON.parse(raw) as HandoffState);
  };

  const salesOf = async (customerId: number) =>
    (await revgas.sales.list({ customer_id: customerId })).pagination.total_count;

  const attemptsOf = (cycleIds: string[]) =>
    db
      .select({
        cycleId: saleAttempts.cycleId,
        status: saleAttempts.status,
        errorKind: saleAttempts.errorKind,
        erpSaleId: saleAttempts.erpSaleId,
      })
      .from(saleAttempts)
      .where(inArray(saleAttempts.cycleId, cycleIds));

  const registerAsNewCustomer = async (driver: ConversationDriver) => {
    await driver.say('oi');
    await driver.say(NAME);
    await driver.say(CPF);
    await driver.say(CEP);
    await driver.say('120');
    await driver.tap('address:ok');
  };

  const orderUntil = async (driver: ConversationDriver, until: 'quantity' | 'summary') => {
    await driver.tap('product:900000101');
    if (until === 'quantity') return;
    await driver.tap('qty:1');
    await driver.tap('pay:PIX');
  };

  const newCustomerUntilSummary = async (driver: ConversationDriver) => {
    await registerAsNewCustomer(driver);
    await orderUntil(driver, 'summary');
    expect(driver.choiceStartingWith('summary:confirm')).toBeTruthy();
    await driver.state();
  };

  const customerIdOf = async (driver: ConversationDriver) => {
    const found = await revgas.customers.findByPhone(driver.phone);
    return found[0]?.id as number;
  };

  beforeAll(async () => {
    app = await createApp();
    request = supertest(app.getHttpServer());
    whatsapp = app.get(WHATSAPP_CLIENT);
    chatwoot = app.get(CHATWOOT_CLIENT);
    revgas = app.get(REVGAS_CLIENT);
    redis = app.get(REDIS);
    db = app.get(DRIZZLE);
    (app.get(VIACEP_CLIENT) as FakeViacepClient).set(CEP, {
      postalCode: CEP,
      street: 'Rua das Flores',
      neighborhood: 'Centro',
      city: 'Teresina',
      state: 'PI',
    });
  }, 30000);

  beforeEach(() => {
    whatsapp.clear();
    chatwoot.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    for (const driver of drivers) await driver.cleanup();
    const cycles = drivers.flatMap(driver => driver.cycleIds());
    if (cycles.length > 0) {
      await db.delete(saleAttempts).where(inArray(saleAttempts.cycleId, cycles));
    }
    if (deskMessageIds.length > 0) {
      await redis.del(...deskMessageIds.map(id => `${DESK_EVENT_PREFIX}:${id}`));
    }
    const phones = drivers.map(driver => driver.phone);
    if (phones.length > 0) {
      await redis.del(
        ...phones.flatMap(phone => [
          `${ORDER_PREFIX}:${phone}`,
          `${LOCK_PREFIX}:${phone}`,
          `${IDENTITY_PREFIX}:${phone}`,
          `${HANDOFF_PREFIX}:${phone}`,
          `${THREAD_PREFIX}:${phone}`,
          `${CONTACT_PREFIX}:${phone}`,
        ]),
      );
    }
    await app.close();
  }, 30000);

  it('usa os fakes de RevGás e Chatwoot', () => {
    expect(revgas).toBeInstanceOf(FakeRevgasClient);
    expect(chatwoot.conversations.size).toBe(0);
  });

  it('cliente novo compra do primeiro oi até o número do pedido', async () => {
    const driver = newDriver();
    await newCustomerUntilSummary(driver);
    const cycleId = (await driver.state())?.cycleId as string;
    const customerId = await customerIdOf(driver);
    expect(customerId).toBeGreaterThan(0);
    const before = await salesOf(customerId);

    await driver.tap(driver.choiceStartingWith('summary:confirm'));

    const sales = (await revgas.sales.list({ customer_id: customerId })).data;
    expect(sales).toHaveLength(before + 1);
    expect(driver.lastText()).toContain(msg.demoSaleCreated(sales[0].id, sales[0].total as number));
    expect(await attemptsOf([cycleId])).toEqual([
      { cycleId, status: 'registered', errorKind: null, erpSaleId: sales[0].id },
    ]);
    expect(await driver.state()).toBeNull();
    const created = await revgas.customers.get(customerId);
    expect(created).toMatchObject({ name: NAME, cpf: '52998224725', phones: [driver.phone] });
  });

  it('venda incerta abre um handoff e bloqueia nova compra depois de resolvida', async () => {
    const driver = newDriver();
    await newCustomerUntilSummary(driver);
    const customerId = await customerIdOf(driver);
    const firstCycle = (await driver.state())?.cycleId as string;
    vi.spyOn(revgas.sales, 'create').mockRejectedValueOnce(
      new RevgasUnknownOutcomeError('timeout simulado', 'timeout'),
    );

    await driver.tap(driver.choiceStartingWith('summary:confirm'));

    expect(driver.lastText()).toContain(msg.saleUncertain);
    expect(await salesOf(customerId)).toBe(0);
    expect(await attemptsOf([firstCycle])).toEqual([
      expect.objectContaining({ status: 'uncertain', errorKind: 'timeout', erpSaleId: null }),
    ]);
    await vi.waitFor(async () =>
      expect((await handoffOf(driver.phone))?.reason).toBe('sale_uncertain'),
    );
    expect(chatwoot.conversations.size).toBe(1);
    const conversation = [...chatwoot.conversations.values()][0];
    const uncertainNotices = () =>
      whatsapp.sent.filter(sent => JSON.stringify(sent.body).includes(msg.saleUncertain)).length;
    expect(uncertainNotices()).toBe(1);

    await driver.say('e o meu pedido?', { silent: true });
    await postDesk(
      agentMessageWebhook({
        phone: driver.phone,
        content: 'Vou conferir com a revenda',
        messageId: newDeskMessageId(),
        conversationId: conversation?.id,
      }),
    );
    await vi.waitFor(async () => expect((await handoffOf(driver.phone))?.status).toBe('active'));
    await postDesk(resolvedWebhook({ phone: driver.phone, conversationId: conversation?.id }));
    await vi.waitFor(async () => expect(await handoffOf(driver.phone)).toBeNull());
    expect(await driver.state()).toBeNull();

    expect(uncertainNotices()).toBe(1);

    await driver.say('oi');
    await driver.tap('address:0');
    await orderUntil(driver, 'summary');
    const secondCycle = (await driver.state())?.cycleId as string;
    expect(secondCycle).not.toBe(firstCycle);
    await driver.tap(driver.choiceStartingWith('summary:confirm'));

    expect(driver.lastText()).toContain(msg.saleUncertain);
    expect(uncertainNotices()).toBe(2);
    expect(await salesOf(customerId)).toBe(0);
    expect(await attemptsOf([secondCycle])).toEqual([]);
  });

  it('botão de confirmar de ciclo anterior não cria venda', async () => {
    const driver = newDriver();
    await newCustomerUntilSummary(driver);
    const customerId = await customerIdOf(driver);
    const oldConfirm = driver.choiceStartingWith('summary:confirm');
    await driver.tap(oldConfirm);
    expect(await salesOf(customerId)).toBe(1);

    await driver.say('oi');
    await driver.tap('repeat:yes');
    expect(driver.choiceStartingWith('summary:confirm')).not.toBe(oldConfirm);

    await driver.tap(oldConfirm);

    expect(await salesOf(customerId)).toBe(1);
    expect((await driver.state())?.step).toBe('summary');
  });

  it('confirmar depois de o pedido expirar não cria venda', async () => {
    const driver = newDriver();
    await newCustomerUntilSummary(driver);
    const customerId = await customerIdOf(driver);
    const confirm = driver.choiceStartingWith('summary:confirm');
    await driver.expireOrder();

    await driver.tap(confirm);

    expect(await salesOf(customerId)).toBe(0);
    expect(driver.lastText()).toContain(msg.welcomeBack('Joao'));
    expect((await driver.state())?.step).not.toBe('creatingSale');
  });

  it('cadastro recusado duas vezes leva ao atendente', async () => {
    const driver = newDriver();
    await driver.say('oi');
    await driver.say(NAME);
    await driver.say(CPF);
    await driver.say(CEP);
    await driver.say('120');
    vi.spyOn(revgas.customers, 'create').mockRejectedValue(
      new RevgasValidationError('cadastro recusado', []),
    );

    await driver.tap('address:ok');
    expect(driver.lastText()).toContain(msg.registerFailed);
    await driver.tap('address:ok');

    expect(driver.lastText()).toContain(msg.identityHandoff);
    await vi.waitFor(async () =>
      expect((await handoffOf(driver.phone))?.reason).toBe('identity_failure'),
    );
    expect(chatwoot.conversations.size).toBe(1);
    expect(await driver.state()).toBeNull();
  });

  it('mensagens quase simultâneas do mesmo telefone não misturam o estado', async () => {
    const shape = async (driver: ConversationDriver) => {
      const state = await driver.state();
      return state && { step: state.step, quantity: state.quantity, product: state.product?.id };
    };
    const forward = newDriver();
    await registerAsNewCustomer(forward);
    await orderUntil(forward, 'quantity');
    await forward.say('2');
    await forward.say('cancelar');
    const backward = newDriver();
    await registerAsNewCustomer(backward);
    await orderUntil(backward, 'quantity');
    await backward.say('cancelar');
    await backward.say('2');
    const together = newDriver();
    await registerAsNewCustomer(together);
    await orderUntil(together, 'quantity');

    await together.together([{ say: '2' }, { say: 'cancelar' }]);

    const outcomes = [await shape(forward), await shape(backward)];
    expect(outcomes).toContainEqual(await shape(together));
    expect(whatsapp.sent.map(sent => JSON.stringify(sent.body)).join(' ')).not.toContain(msg.busy);
  });
});
