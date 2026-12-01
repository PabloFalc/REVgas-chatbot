import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type Redis from 'ioredis';
import { REDIS } from 'src/infra/cache/redis.client';
import { DRIZZLE } from 'src/infra/database/drizzle-client';
import type * as schema from 'src/infra/database/schemas';
import { saleAttempts } from 'src/infra/database/schemas';
import { CHATWOOT_CLIENT } from 'src/integrations/chatwoot/chatwoot.client';
import type { FakeChatwootClient } from 'src/integrations/chatwoot/fake-chatwoot.client';
import type { FakeRevgasClient } from 'src/integrations/revgas/fake-revgas.client';
import { REVGAS_CLIENT } from 'src/integrations/revgas/revgas.client';
import type { FakeViacepClient } from 'src/integrations/viacep/fake-viacep.client';
import { VIACEP_CLIENT } from 'src/integrations/viacep/viacep.client';
import type { FakeWhatsappClient } from 'src/integrations/whatsapp/fake-whatsapp.client';
import { WHATSAPP_CLIENT } from 'src/integrations/whatsapp/whatsapp.client';
import {
  IDENTITY_PREFIX,
  LOCK_PREFIX,
  ORDER_PREFIX,
} from 'src/modules/conversation/state/conversation.repository';
import type { HandoffState } from 'src/modules/handoff/contracts/handoff.types';
import {
  CONTACT_PREFIX,
  DESK_EVENT_PREFIX,
  HANDOFF_PREFIX,
  THREAD_PREFIX,
} from 'src/modules/handoff/handoff.repository';
import supertest from 'supertest';
import { ConversationDriver, type ReplyView, viewOf } from '../../support/conversation-driver';
import {
  agentMessageWebhook,
  resolvedWebhook,
  signedHeaders,
} from '../../support/integrations/chatwoot/webhook.testing';
import { createApp } from '../setup-e2e';

vi.hoisted(() => {
  process.env.SERVICE_HOURS = '';
  process.env.STORE_PHONE = '86999990000';
  process.env.MVP_NOTICE = 'false';
});

const DESK_SECRET = 'e2e-chatwoot-webhook-secret';
const DESK_PATH = '/webhooks/chatwoot';
const CEP = '64000000';
const NAME = 'Joao Pereira Lima';
const NAME_RECURRING = 'Joao Pereira Souza';
const NAME_HANDOFF = 'Joao Pereira Alves';
const NEW_CUSTOMER_PHONE = '5586900000101';
const RECURRING_PHONE = '5586900000102';
const HANDOFF_PHONE = '5586900000103';
const CPF_NEW_CUSTOMER = '529.982.247-25';
const CPF_RECURRING = '111.444.777-35';
const CPF_HANDOFF = '390.533.447-05';

interface Step {
  entrada: string;
  respostas: { tipo: string; texto: string; opcoes: string[] }[];
}

function normalize(text: string): string {
  return text
    .replace(/n[ºo] \d+/g, 'nº <pedido>')
    .replace(/(summary:confirm:\d+):[0-9a-f]{8}/g, '$1:<ciclo>');
}

function project(entrada: string, replies: ReplyView[]): Step {
  return {
    entrada: normalize(entrada),
    respostas: replies.map(reply => ({
      tipo: reply.kind,
      texto: normalize(reply.text),
      opcoes: reply.choices.map(choice => normalize(`${choice.id} | ${choice.title}`)),
    })),
  };
}

function transcript(name: string, steps: Step[]): string {
  return `${JSON.stringify({ jornada: name, passos: steps }, null, 2)}\n`;
}

describe('Golden de jornadas no serviço de conversa (G4)', { timeout: 60000 }, () => {
  let app: NestFastifyApplication;
  let request: ReturnType<typeof supertest>;
  let whatsapp: FakeWhatsappClient;
  let chatwoot: FakeChatwootClient;
  let revgas: FakeRevgasClient;
  let redis: Redis;
  let db: NodePgDatabase<typeof schema>;
  const drivers: ConversationDriver[] = [];
  const deskMessageIds: number[] = [];

  const driverFor = (phone: string) => {
    const driver = new ConversationDriver(app, phone);
    drivers.push(driver);
    return driver;
  };

  const phoneKeys = (phone: string) => [
    `${ORDER_PREFIX}:${phone}`,
    `${LOCK_PREFIX}:${phone}`,
    `${IDENTITY_PREFIX}:${phone}`,
    `${HANDOFF_PREFIX}:${phone}`,
    `${THREAD_PREFIX}:${phone}`,
    `${CONTACT_PREFIX}:${phone}`,
  ];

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

  const sentTo = (phone: string) =>
    whatsapp.sent.filter(sent => sent.to === phone).map(sent => viewOf(sent));

  const recorder = (steps: Step[]) => ({
    say: async (driver: ConversationDriver, content: string, silent = false) => {
      steps.push(project(`texto: ${content}`, await driver.say(content, silent ? { silent } : {})));
    },
    tap: async (driver: ConversationDriver, id: string) => {
      steps.push(project(`escolha: ${id}`, await driver.tap(id)));
    },
  });

  const register = async (driver: ConversationDriver, name: string, cpf: string) => {
    await driver.say('oi');
    await driver.say(name);
    await driver.say(cpf);
    await driver.say(CEP);
    await driver.say('120');
    await driver.tap('address:ok');
  };

  const clearPhones = async () => {
    await redis.del(...[NEW_CUSTOMER_PHONE, RECURRING_PHONE, HANDOFF_PHONE].flatMap(phoneKeys));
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
    await clearPhones();
  }, 30000);

  beforeEach(() => {
    whatsapp.clear();
    chatwoot.clear();
  });

  afterEach(() => {
    revgas.sales.clearFailures();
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
    await clearPhones();
    await app.close();
  }, 30000);

  it('cliente novo compra do primeiro oi até o número do pedido', async () => {
    const steps: Step[] = [];
    const chat = recorder(steps);
    const driver = driverFor(NEW_CUSTOMER_PHONE);

    await chat.say(driver, 'oi');
    await chat.say(driver, NAME);
    await chat.say(driver, CPF_NEW_CUSTOMER);
    await chat.say(driver, CEP);
    await chat.say(driver, '120');
    await chat.tap(driver, 'address:ok');
    await chat.tap(driver, 'product:900000101');
    await chat.tap(driver, 'qty:1');
    await chat.tap(driver, 'pay:PIX');
    await driver.state();
    await chat.tap(driver, driver.choiceStartingWith('summary:confirm'));

    await expect(transcript('cliente-novo', steps)).toMatchFileSnapshot(
      './__golden__/cliente-novo.txt',
    );
  });

  it('cliente recorrente repete o pedido e a venda fica incerta', async () => {
    const driver = driverFor(RECURRING_PHONE);
    await register(driver, NAME_RECURRING, CPF_RECURRING);
    await driver.tap('product:900000101');
    await driver.tap('qty:1');
    await driver.tap('pay:PIX');
    await driver.state();
    await driver.tap(driver.choiceStartingWith('summary:confirm'));
    whatsapp.clear();

    const steps: Step[] = [];
    const chat = recorder(steps);
    await chat.say(driver, 'oi');
    await chat.tap(driver, 'repeat:yes');
    await driver.state();
    revgas.sales.failNext('timeout');
    await chat.tap(driver, driver.choiceStartingWith('summary:confirm'));
    await vi.waitFor(async () =>
      expect((await handoffOf(RECURRING_PHONE))?.reason).toBe('sale_uncertain'),
    );
    await chat.say(driver, 'e o meu pedido?', true);

    await expect(transcript('recorrente-com-venda-incerta', steps)).toMatchFileSnapshot(
      './__golden__/recorrente-com-venda-incerta.txt',
    );
  });

  it('handoff com atendente silencia o bot e devolve a conversa depois', async () => {
    const driver = driverFor(HANDOFF_PHONE);
    await register(driver, NAME_HANDOFF, CPF_HANDOFF);
    whatsapp.clear();

    const steps: Step[] = [];
    const chat = recorder(steps);
    await chat.say(driver, 'atendente');
    await vi.waitFor(async () => expect((await handoffOf(HANDOFF_PHONE))?.status).toBe('queued'));
    const conversation = [...chatwoot.conversations.values()][0];

    const beforeAgent = sentTo(HANDOFF_PHONE).length;
    await postDesk(
      agentMessageWebhook({
        phone: HANDOFF_PHONE,
        content: 'Oi, aqui é o atendimento. Já vou conferir.',
        messageId: newDeskMessageId(),
        conversationId: conversation?.id,
      }),
    );
    await vi.waitFor(async () => expect((await handoffOf(HANDOFF_PHONE))?.status).toBe('active'));
    await vi.waitFor(() => expect(sentTo(HANDOFF_PHONE).length).toBeGreaterThan(beforeAgent));
    steps.push(project('atendente escreve no Chatwoot', sentTo(HANDOFF_PHONE).slice(beforeAgent)));

    await chat.say(driver, 'ok, aguardo', true);

    await postDesk(resolvedWebhook({ phone: HANDOFF_PHONE, conversationId: conversation?.id }));
    await vi.waitFor(async () => expect(await handoffOf(HANDOFF_PHONE)).toBeNull());
    await chat.say(driver, 'oi');

    await expect(transcript('handoff-com-atendente', steps)).toMatchFileSnapshot(
      './__golden__/handoff-com-atendente.txt',
    );
  });
});
