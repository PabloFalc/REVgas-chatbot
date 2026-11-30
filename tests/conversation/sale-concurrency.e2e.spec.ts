import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { eq, inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type Redis from 'ioredis';
import { RevgasUnknownOutcomeError } from 'src/core/errors/revgas/revgas.errors';
import { REDIS } from 'src/infra/cache/redis.client';
import { RedisService } from 'src/infra/cache/redis.service';
import { DRIZZLE } from 'src/infra/database/drizzle-client';
import type * as schema from 'src/infra/database/schemas';
import { saleAttempts } from 'src/infra/database/schemas';
import { FAKE_CUSTOMERS } from 'src/integrations/revgas/customers/customers.fixtures';
import { FakeRevgasClient } from 'src/integrations/revgas/fake-revgas.client';
import { REVGAS_CLIENT } from 'src/integrations/revgas/revgas.client';
import { FakeWhatsappClient } from 'src/integrations/whatsapp/fake-whatsapp.client';
import { signPayload } from 'src/integrations/whatsapp/webhook/signature';
import { WHATSAPP_CLIENT } from 'src/integrations/whatsapp/whatsapp.client';
import { msg } from 'src/modules/conversation/flow/messages/messages';
import {
  ConversationRepository,
  IDENTITY_PREFIX,
  INBOUND_PREFIX,
  LOCK_PREFIX,
  ORDER_PREFIX,
  REMINDER_SET,
} from 'src/modules/conversation/state/conversation.repository';
import {
  CONTACT_PREFIX,
  HANDOFF_PREFIX,
  THREAD_PREFIX,
} from 'src/modules/handoff/handoff.repository';
import supertest from 'supertest';
import { createApp } from '../setup-e2e';
import { textWebhook } from '../support/integrations/whatsapp/testing/webhook.testing';

const SECRET = 'e2e-whatsapp-app-secret-0123456789';
const PATH = '/webhooks/whatsapp';
const PHONE = '5586900000001';
const SEQUENTIAL_PHONE = '5586900000002';

describe('Concorrência de venda e scripts Redis (e2e)', () => {
  let app: NestFastifyApplication;
  let request: ReturnType<typeof supertest>;
  let whatsapp: FakeWhatsappClient;
  let revgas: FakeRevgasClient;
  let repository: ConversationRepository;
  let cache: RedisService;
  let redis: Redis;
  let db: NodePgDatabase<typeof schema>;
  const inboundIds: string[] = [];
  const phones = [PHONE, SEQUENTIAL_PHONE];
  const cacheKeys: string[] = [];
  const scheduleMembers: string[] = [];
  const cycles: string[] = [];

  const newPhone = () => {
    const phone = `55869${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
    phones.push(phone);
    return phone;
  };

  const newId = () => {
    const id = `wamid.e2e.${randomUUID()}`;
    inboundIds.push(id);
    return id;
  };

  const post = (text: string, phone: string, id = newId()) => {
    const raw = JSON.stringify(textWebhook(text, id, phone));
    return request
      .post(PATH)
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signPayload(raw, SECRET))
      .send(raw)
      .expect(200);
  };

  const postChoice = (choiceId: string, phone: string, id = newId()) => {
    const raw = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'WABA_ID',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { display_phone_number: '5586000000000', phone_number_id: '1122334455' },
                contacts: [{ profile: { name: 'Cliente Teste' }, wa_id: phone }],
                messages: [
                  {
                    from: phone,
                    id,
                    timestamp: '1760000000',
                    type: 'interactive',
                    interactive: {
                      type: 'list_reply',
                      list_reply: { id: choiceId, title: choiceId },
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    return request
      .post(PATH)
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signPayload(raw, SECRET))
      .send(raw)
      .expect(200);
  };

  const sentBodies = () => whatsapp.sent.map(sent => JSON.stringify(sent.body)).join(' ');

  const clearPhoneState = async () => {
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
  };

  const startOrderFlow = async (phone: string) => {
    await post('oi', phone);
    await vi.waitFor(() => expect(whatsapp.sent.length).toBeGreaterThan(0));
    whatsapp.clear();
    const cpf = FAKE_CUSTOMERS.find(customer => customer.phones?.includes(phone))?.cpf ?? '';
    await post(cpf, phone);
    await vi.waitFor(() => expect(sentBodies()).toMatch(/address:0|repeat:yes/));
    if (sentBodies().includes('repeat:yes')) {
      whatsapp.clear();
      await postChoice('repeat:yes', phone);
      await vi.waitFor(() => expect(sentBodies()).toContain(msg.confirm));
      return;
    }
    whatsapp.clear();
    await postChoice('address:0', phone);
    await vi.waitFor(() => expect(whatsapp.sent.length).toBeGreaterThan(0));
    whatsapp.clear();
    await postChoice('product:900000101', phone);
    await vi.waitFor(() => expect(whatsapp.sent.length).toBeGreaterThan(0));
    whatsapp.clear();
    await postChoice('qty:1', phone);
    await vi.waitFor(() => expect(whatsapp.sent.length).toBeGreaterThan(0));
    whatsapp.clear();
    await postChoice('pay:PIX', phone);
    await vi.waitFor(() => expect(sentBodies()).toContain(msg.confirm));
  };

  const sendUntilSummary = async (phone: string) => {
    await post('oi', phone);
    await vi.waitFor(() => expect(whatsapp.sent.length).toBeGreaterThan(0));
    whatsapp.clear();
    const cpf = FAKE_CUSTOMERS.find(customer => customer.phones?.includes(phone))?.cpf ?? '';
    await post(cpf, phone);
    await vi.waitFor(() => expect(sentBodies()).toContain('address:0'));
    whatsapp.clear();
    await postChoice('address:0', phone);
    await vi.waitFor(() => expect(whatsapp.sent.length).toBeGreaterThan(0));
    whatsapp.clear();
    await postChoice('product:900000101', phone);
    await vi.waitFor(() => expect(whatsapp.sent.length).toBeGreaterThan(0));
    whatsapp.clear();
    await postChoice('qty:1', phone);
    await vi.waitFor(() => expect(whatsapp.sent.length).toBeGreaterThan(0));
    whatsapp.clear();
    await postChoice('pay:PIX', phone);
    await vi.waitFor(() => expect(sentBodies()).toContain(msg.confirm));
  };

  beforeAll(async () => {
    app = await createApp();
    request = supertest(app.getHttpServer());
    whatsapp = app.get(WHATSAPP_CLIENT);
    revgas = app.get(REVGAS_CLIENT);
    repository = app.get(ConversationRepository);
    cache = app.get(RedisService);
    redis = app.get(REDIS);
    db = app.get(DRIZZLE);
    await clearPhoneState();
  }, 30000);

  beforeEach(() => {
    whatsapp.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (inboundIds.length > 0) {
      await redis.del(...inboundIds.map(id => `${INBOUND_PREFIX}:${id}`));
    }
    await clearPhoneState();
    if (cacheKeys.length > 0) await redis.del(...cacheKeys);
    if (scheduleMembers.length > 0) await redis.zrem(REMINDER_SET, ...scheduleMembers);
    if (cycles.length > 0)
      await db.delete(saleAttempts).where(inArray(saleAttempts.cycleId, cycles));
    await app.close();
  }, 30000);

  it('usa o fake RevGás e o fake WhatsApp', () => {
    expect(revgas).toBeInstanceOf(FakeRevgasClient);
    expect(whatsapp).toBeInstanceOf(FakeWhatsappClient);
  });

  it('confirma duas mensagens concorrentes como uma única venda e envia um número', async () => {
    await sendUntilSummary(PHONE);
    const cycleId = (await repository.loadOrder(PHONE))?.cycleId;
    if (!cycleId) throw new Error('Pedido sem ciclo');
    cycles.push(cycleId);
    const saleCount = (await revgas.sales.list()).pagination.total_count;
    const confirm = `summary:confirm:1:${cycleId.slice(0, 8)}`;
    await Promise.all([postChoice(confirm, PHONE), postChoice(confirm, PHONE)]);

    await vi.waitFor(async () =>
      expect((await revgas.sales.list()).pagination.total_count).toBe(saleCount + 1),
    );
    const sale = (await revgas.sales.list()).data[0];
    const total = sale.total;
    if (total === null || total === undefined) throw new Error('Venda sem total');
    await vi.waitFor(() =>
      expect(
        whatsapp.sent.filter(sent =>
          JSON.stringify(sent.body).includes(msg.demoSaleCreated(sale.id, total)),
        ),
      ).toHaveLength(1),
    );
    const attempts = await db
      .select({ status: saleAttempts.status, erpSaleId: saleAttempts.erpSaleId })
      .from(saleAttempts)
      .where(eq(saleAttempts.cycleId, cycleId));
    expect(attempts).toEqual([{ status: 'registered', erpSaleId: sale.id }]);
  });

  it('uma confirmação posterior à venda não cria outra venda', async () => {
    await sendUntilSummary(SEQUENTIAL_PHONE);
    const cycleId = (await repository.loadOrder(SEQUENTIAL_PHONE))?.cycleId;
    if (!cycleId) throw new Error('Pedido sem ciclo');
    cycles.push(cycleId);
    const confirm = `summary:confirm:1:${cycleId.slice(0, 8)}`;
    const saleCount = (await revgas.sales.list()).pagination.total_count;
    await postChoice(confirm, SEQUENTIAL_PHONE);
    await vi.waitFor(async () =>
      expect((await revgas.sales.list()).pagination.total_count).toBe(saleCount + 1),
    );
    const afterSale = (await revgas.sales.list()).pagination.total_count;
    const sale = (await revgas.sales.list()).data[0];
    const total = sale.total;
    if (total === null || total === undefined) throw new Error('Venda sem total');
    await vi.waitFor(() =>
      expect(
        whatsapp.sent.filter(sent =>
          JSON.stringify(sent.body).includes(msg.demoSaleCreated(sale.id, total)),
        ),
      ).toHaveLength(1),
    );
    whatsapp.clear();
    await postChoice(confirm, SEQUENTIAL_PHONE);

    await vi.waitFor(() => expect(whatsapp.sent.length).toBeGreaterThan(0));
    expect((await revgas.sales.list()).pagination.total_count).toBe(afterSale);
  });

  it('mantém tentativa incerta consultável após expirar o estado Redis', async () => {
    const create = vi
      .spyOn(revgas.sales, 'create')
      .mockRejectedValue(new RevgasUnknownOutcomeError('timeout simulado', 'timeout'));
    await clearPhoneState();
    await startOrderFlow(PHONE);
    const firstCycle = (await repository.loadOrder(PHONE))?.cycleId;
    if (!firstCycle) throw new Error('Pedido sem ciclo');
    cycles.push(firstCycle);
    await postChoice(`summary:confirm:1:${firstCycle.slice(0, 8)}`, PHONE);
    await vi.waitFor(() => expect(sentBodies()).toContain(msg.saleUncertain));
    expect(create).toHaveBeenCalledTimes(1);

    await redis.del(`${ORDER_PREFIX}:${PHONE}`, `${HANDOFF_PREFIX}:${PHONE}`);
    expect(await repository.loadOrder(PHONE)).toBeNull();
    const rows = await db
      .select({ status: saleAttempts.status })
      .from(saleAttempts)
      .where(eq(saleAttempts.cycleId, firstCycle));
    expect(rows).toEqual([{ status: 'uncertain' }]);

    whatsapp.clear();
    await post('oi', PHONE);
    await vi.waitFor(() => expect(sentBodies()).toContain('repeat:yes'));
    whatsapp.clear();
    await postChoice('repeat:yes', PHONE);
    await vi.waitFor(() => expect(sentBodies()).toContain(msg.confirm));
    const secondCycle = (await repository.loadOrder(PHONE))?.cycleId;
    if (!secondCycle) throw new Error('Pedido sem ciclo');
    cycles.push(secondCycle);
    expect(secondCycle).not.toBe(firstCycle);
    whatsapp.clear();
    await postChoice(`summary:confirm:1:${secondCycle.slice(0, 8)}`, PHONE);

    await vi.waitFor(() => expect(sentBodies()).toContain(msg.saleUncertain));
    expect(create).toHaveBeenCalledTimes(1);
    const after = await db
      .select({ cycleId: saleAttempts.cycleId, status: saleAttempts.status })
      .from(saleAttempts)
      .where(inArray(saleAttempts.cycleId, [firstCycle, secondCycle]));
    expect(after).toEqual([{ cycleId: firstCycle, status: 'uncertain' }]);
  });

  it('não cria segunda venda para a mesma tentativa quando a deduplicação Redis falha', async () => {
    vi.spyOn(repository, 'claimMessage').mockResolvedValue(true);
    await clearPhoneState();
    await startOrderFlow(SEQUENTIAL_PHONE);
    const cycleId = (await repository.loadOrder(SEQUENTIAL_PHONE))?.cycleId;
    if (!cycleId) throw new Error('Pedido sem ciclo');
    cycles.push(cycleId);
    const create = vi.spyOn(revgas.sales, 'create');
    const eventId = newId();
    const confirm = `summary:confirm:1:${cycleId.slice(0, 8)}`;

    await postChoice(confirm, SEQUENTIAL_PHONE, eventId);
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(whatsapp.sent.length).toBeGreaterThan(0));
    await postChoice(confirm, SEQUENTIAL_PHONE, eventId);
    await vi.waitFor(() => expect(whatsapp.sent.length).toBeGreaterThan(1));

    expect(create).toHaveBeenCalledTimes(1);
    const rows = await db
      .select({ status: saleAttempts.status })
      .from(saleAttempts)
      .where(eq(saleAttempts.cycleId, cycleId));
    expect(rows).toEqual([{ status: 'registered' }]);
  });

  it('claimReminder concorrente concede a reserva para apenas um chamador', async () => {
    const phone = newPhone();
    const dueAt = Date.now() - 60_000;
    scheduleMembers.push(phone);
    await repository.scheduleReminder(phone, new Date(dueAt));

    const claims = await Promise.all([
      repository.claimReminder(phone, dueAt),
      repository.claimReminder(phone, dueAt),
    ]);

    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  it('segunda mensagem não roda em paralelo com turno longo', async () => {
    const phone = newPhone();
    const lockKey = `${LOCK_PREFIX}:${phone}`;
    let release: () => void = () => undefined;
    const holding = new Promise<void>(resolve => {
      release = resolve;
    });
    const second = vi.fn(async () => 'paralelo');
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const first = repository.tryPhoneLock(phone, async () => {
        await holding;
        return 'primeiro';
      });
      await vi.waitFor(async () => expect(await redis.exists(lockKey)).toBe(1));
      await expect(redis.ttl(lockKey)).resolves.toBeGreaterThan(100);

      await redis.pexpire(lockKey, 1500);
      await vi.advanceTimersByTimeAsync(40_000);
      await vi.waitFor(async () => expect(await redis.ttl(lockKey)).toBeGreaterThan(100));
      await new Promise(resolve => setTimeout(resolve, 1700));

      await expect(repository.tryPhoneLock(phone, second)).resolves.toEqual({ ran: false });
      expect(second).not.toHaveBeenCalled();

      release();
      await expect(first).resolves.toEqual({ ran: true, value: 'primeiro' });
      await expect(redis.exists(lockKey)).resolves.toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      await expect(repository.tryPhoneLock(phone, second)).resolves.toEqual({
        ran: true,
        value: 'paralelo',
      });
    } finally {
      release();
      vi.useRealTimers();
    }
  });

  it('deleteIfEquals remove a chave somente quando o token corresponde', async () => {
    const prefix = 'e2e';
    const key = `delete-if-equals:${randomUUID()}`;
    cacheKeys.push(`${prefix}:${key}`);
    await redis.set(`${prefix}:${key}`, JSON.stringify('token-atual'));

    await expect(cache.deleteIfEquals({ prefix, key, value: 'token-anterior' })).resolves.toBe(
      false,
    );
    await expect(redis.get(`${prefix}:${key}`)).resolves.toBe(JSON.stringify('token-atual'));
    await expect(cache.deleteIfEquals({ prefix, key, value: 'token-atual' })).resolves.toBe(true);
    await expect(redis.get(`${prefix}:${key}`)).resolves.toBeNull();
  });
});
