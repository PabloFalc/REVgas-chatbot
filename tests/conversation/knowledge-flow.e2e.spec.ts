import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type Redis from 'ioredis';
import { REDIS } from 'src/infra/cache/redis.client';
import { FakeLlmClient } from 'src/integrations/llm/fake-llm.client';
import { LLM_CLIENT } from 'src/integrations/llm/llm.client';
import type { FakeRevgasClient } from 'src/integrations/revgas/fake-revgas.client';
import { REVGAS_CLIENT } from 'src/integrations/revgas/revgas.client';
import type { FakeWhatsappClient } from 'src/integrations/whatsapp/fake-whatsapp.client';
import { signPayload } from 'src/integrations/whatsapp/webhook/signature';
import { WHATSAPP_CLIENT } from 'src/integrations/whatsapp/whatsapp.client';
import { ConversationService } from 'src/modules/conversation/conversation.service';
import { msg } from 'src/modules/conversation/flow/messages/messages';
import {
  CPF_ATTEMPTS_PREFIX,
  IDENTITY_PREFIX,
  INBOUND_PREFIX,
  LOCK_PREFIX,
  MISUNDERSTOOD_PREFIX,
  OFFENSE_PREFIX,
  ORDER_PREFIX,
  REMINDER_SET,
} from 'src/modules/conversation/state/conversation.repository';
import supertest from 'supertest';
import { trackHandling } from '../handling';
import { createApp } from '../setup-e2e';
import { textWebhook } from '../support/integrations/whatsapp/testing/webhook.testing';

const SECRET = 'e2e-whatsapp-app-secret-0123456789';
const PATH = '/webhooks/whatsapp';

describe('Fluxo com dúvidas e proteções (e2e)', () => {
  let app: NestFastifyApplication;
  let settle: () => Promise<void>;
  let request: ReturnType<typeof supertest>;
  let whatsapp: FakeWhatsappClient;
  let llm: FakeLlmClient;
  let redis: Redis;
  const ids: string[] = [];
  const phones: string[] = [];
  const verifiedKeys: string[] = [];

  const newPhone = () => {
    const phone = `55869${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
    phones.push(phone);
    return phone;
  };

  const newId = () => {
    const id = `wamid.e2e.${randomUUID()}`;
    ids.push(id);
    return id;
  };

  const send = (text: string, phone: string) => {
    const raw = JSON.stringify(textWebhook(text, newId(), phone));
    return request
      .post(PATH)
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signPayload(raw, SECRET))
      .send(raw)
      .expect(200);
  };

  const questionOf = (topic: 'general') => ({
    intent: 'question',
    products: null,
    quantity: null,
    payment: null,
    address: null,
    newAddress: null,
    topic,
    unknownProduct: null,
    confidence: 0.95,
  });

  const programQuestion = () => {
    llm.respondWith(request_ => {
      if (request_.operation === 'kb-answer') return { object: { answer: null, sources: [] } };
      return { object: questionOf('general') };
    });
  };

  const bodyOf = (sent: { body: Record<string, unknown> }) => JSON.stringify(sent.body);

  beforeAll(async () => {
    app = await createApp();
    settle = trackHandling([app.get(ConversationService)]).settle;
    request = supertest(app.getHttpServer());
    whatsapp = app.get(WHATSAPP_CLIENT);
    llm = app.get(LLM_CLIENT);
    redis = app.get(REDIS);
  }, 30000);

  beforeEach(() => {
    whatsapp.clear();
    llm.clear();
  });

  afterAll(async () => {
    llm.clear();
    if (verifiedKeys.length > 0) await redis.del(...verifiedKeys);
    if (ids.length > 0) {
      await redis.del(...ids.map(id => `${INBOUND_PREFIX}:${id}`));
    }
    if (phones.length > 0) {
      await redis.del(
        ...phones.flatMap(phone => [
          `${ORDER_PREFIX}:${phone}`,
          `${LOCK_PREFIX}:${phone}`,
          `${MISUNDERSTOOD_PREFIX}:${phone}`,
          `${OFFENSE_PREFIX}:${phone}`,
          `${CPF_ATTEMPTS_PREFIX}:${phone}`,
        ]),
      );
      await redis.zrem(REMINDER_SET, ...phones);
      for (const phone of phones) {
        const keys = await redis.keys(`handoff:*${phone}*`);
        if (keys.length > 0) await redis.del(...keys);
      }
    }
    await app.close();
  }, 30000);

  it('usa a LLM simulada nos testes', () => {
    expect(llm).toBeInstanceOf(FakeLlmClient);
  });

  it('mensagem de vazamento responde o texto de segurança e o atendimento, sem chamar a IA', async () => {
    const phone = newPhone();

    await send('tem cheiro de gás aqui', phone);

    await vi.waitFor(() => expect(whatsapp.sent.length).toBeGreaterThanOrEqual(2));
    expect(bodyOf(whatsapp.sent[0])).toContain(msg.emergency);
    const second = bodyOf(whatsapp.sent[1]);
    expect(
      [
        msg.handoffQueued,
        msg.handoffAlreadyQueued,
        msg.talkToStore(),
        'Estamos fechados agora',
      ].some(text => second.includes(text)),
    ).toBe(true);
    expect(llm.calls).toHaveLength(0);
  });

  it('dúvida no meio do pedido responde "não sei" com atendente e Continuar pedido, sem repetir a pergunta', async () => {
    const phone = newPhone();
    await send('oi', phone);
    await vi.waitFor(() => expect(whatsapp.sent.length).toBeGreaterThan(0));
    whatsapp.clear();
    await send('Maria Silva', phone);
    await vi.waitFor(() => expect(bodyOf(whatsapp.sent[0])).toContain(msg.askCpf));
    const saved = async () => {
      const raw = await redis.get(`${ORDER_PREFIX}:${phone}`);
      const { lastInboundAt: _volatile, ...order } = JSON.parse(raw ?? '{}');
      return order;
    };
    const before = await saved();
    expect(before.step).toBe('askCpf');
    expect(before.customer.name).toBe('Maria Silva');
    whatsapp.clear();
    programQuestion();

    await send('vocês entregam domingo?', phone);

    await vi.waitFor(() => expect(whatsapp.sent).toHaveLength(1));
    await settle();
    expect(whatsapp.sent).toHaveLength(1);
    const first = bodyOf(whatsapp.sent[0]);
    expect(whatsapp.sent[0].type).toBe('buttons');
    expect(first).toContain(msg.notKnown);
    expect(first).toContain('handoff:request');
    expect(first).toContain(msg.resumeOrder);
    expect(first).not.toContain(msg.askCpf);
    const { questionModeSince, ...after } = await saved();
    expect(after).toEqual(before);
    expect(typeof questionModeSince).toBe('string');
    const nudgeAt = Number(await redis.zscore(REMINDER_SET, phone));
    expect(nudgeAt - Date.parse(questionModeSince)).toBeLessThanOrEqual(150_000 + 5_000);
    expect(nudgeAt - Date.parse(questionModeSince)).toBeGreaterThanOrEqual(150_000 - 5_000);
  });

  it('primeira mensagem que é dúvida oferece "Fazer pedido" e não salva pedido', async () => {
    const phone = newPhone();
    programQuestion();

    await send('vocês entregam domingo?', phone);

    await vi.waitFor(() => expect(whatsapp.sent).toHaveLength(1));
    await settle();
    expect(whatsapp.sent).toHaveLength(1);
    expect(whatsapp.sent[0].type).toBe('buttons');
    expect(bodyOf(whatsapp.sent[0])).toContain('order:start');
    expect(bodyOf(whatsapp.sent[0])).toContain(msg.orderStart);
    await expect(redis.get(`${ORDER_PREFIX}:${phone}`)).resolves.toBeNull();
    await expect(redis.zscore(REMINDER_SET, phone)).resolves.toBeNull();
  });
  it('consulta venda simulada só depois de verificar o CPF', async () => {
    const phone = newPhone();
    const revgas = app.get<FakeRevgasClient>(REVGAS_CLIENT);
    const customer = await revgas.customers.create({
      name: 'Cliente Status',
      cpf: '12345678909',
      phones: [phone],
    });
    verifiedKeys.push(`${IDENTITY_PREFIX}:${phone}`);
    const sale = await revgas.sales.create({
      customer_id: customer.id,
      channel: 'WHATSAPP',
      location: 'Rua Teste',
      number: '10',
      neighborhood: 'Centro',
      city: 'Teresina',
      state_federation: 'PI',
      option: 'NORMAL',
      products: [{ product_id: 1, quantity: 1, value: 100 }],
      payments: [{ payment_type: 'PIX', value: 100 }],
    });
    await send('cadê meu gás', phone);
    await vi.waitFor(() => expect(whatsapp.sent).toHaveLength(1));
    expect(bodyOf(whatsapp.sent[0])).toContain(msg.askFullCpf);
    expect(bodyOf(whatsapp.sent[0])).not.toContain(`Pedido nº ${sale.id}`);
    whatsapp.clear();
    await send('123.456.789-09', phone);
    await vi.waitFor(() => expect(whatsapp.sent).toHaveLength(1));
    expect(bodyOf(whatsapp.sent[0])).toContain(`Pedido nº ${sale.id}: recebido`);
    await expect(redis.get(`${ORDER_PREFIX}:${phone}`)).resolves.toBeNull();
    expect(llm.calls).toHaveLength(0);
  });
});
