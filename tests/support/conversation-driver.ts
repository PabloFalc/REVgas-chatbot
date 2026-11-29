import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type Redis from 'ioredis';
import { REDIS } from 'src/infra/cache/redis.client';
import type {
  FakeSentMessage,
  FakeWhatsappClient,
} from 'src/integrations/whatsapp/fake-whatsapp.client';
import { textWebhook, webhookPayload } from 'src/integrations/whatsapp/testing/webhook.testing';
import { signPayload } from 'src/integrations/whatsapp/webhook/signature';
import { WHATSAPP_CLIENT } from 'src/integrations/whatsapp/whatsapp.client';
import {
  ConversationRepository,
  INBOUND_PREFIX,
  LOCK_PREFIX,
} from 'src/modules/conversation/conversation.repository';
import type { OrderState } from 'src/modules/conversation/flow/flow.types';
import supertest from 'supertest';

export const WHATSAPP_SECRET = 'e2e-whatsapp-app-secret-0123456789';
const WEBHOOK_PATH = '/webhooks/whatsapp';
const SETTLE_TIMEOUT_MS = 8000;
const SILENT_GRACE_MS = 200;
const STABLE_MS = 600;

export interface ReplyView {
  kind: FakeSentMessage['type'];
  text: string;
  choices: { id: string; title: string }[];
}

export type Utterance = { say: string } | { tap: string };

export interface SayOptions {
  silent?: boolean;
}

function viewOf(sent: FakeSentMessage): ReplyView {
  const body = sent.body as {
    text?: { body?: string };
    interactive?: {
      body?: { text?: string };
      action?: {
        buttons?: { reply: { id: string; title: string } }[];
        sections?: { rows: { id: string; title: string }[] }[];
      };
    };
  };
  const action = body.interactive?.action;
  const choices = [
    ...(action?.buttons?.map(button => button.reply) ?? []),
    ...(action?.sections?.flatMap(section => section.rows) ?? []),
  ];
  return {
    kind: sent.type,
    text: body.text?.body ?? body.interactive?.body?.text ?? '',
    choices: choices.map(({ id, title }) => ({ id, title })),
  };
}

function choiceWebhook(choiceId: string, messageId: string, phone: string) {
  return webhookPayload({
    contacts: [{ profile: { name: 'Cliente Teste' }, wa_id: phone }],
    messages: [
      {
        from: phone,
        id: messageId,
        timestamp: '1760000000',
        type: 'interactive',
        interactive: { type: 'list_reply', list_reply: { id: choiceId, title: choiceId } },
      },
    ],
  });
}

export class ConversationDriver {
  readonly phone: string;
  private readonly request: ReturnType<typeof supertest>;
  private readonly whatsapp: FakeWhatsappClient;
  private readonly redis: Redis;
  private readonly repository: ConversationRepository;
  private readonly messageIds: string[] = [];
  private last: ReplyView[] = [];
  private readonly cycles = new Set<string>();

  constructor(app: NestFastifyApplication, phone: string) {
    this.phone = phone;
    this.request = supertest(app.getHttpServer());
    this.whatsapp = app.get(WHATSAPP_CLIENT);
    this.redis = app.get(REDIS);
    this.repository = app.get(ConversationRepository);
  }

  async say(content: string, options: SayOptions = {}): Promise<ReplyView[]> {
    return this.deliver(textWebhook(content, this.newMessageId(), this.phone), options);
  }

  async tap(choiceId: string, options: SayOptions = {}): Promise<ReplyView[]> {
    return this.deliver(choiceWebhook(choiceId, this.newMessageId(), this.phone), options);
  }

  lastReplies(): ReplyView[] {
    return this.last;
  }

  lastText(): string {
    return this.last.map(reply => reply.text).join('\n');
  }

  choiceIds(): string[] {
    return this.last.flatMap(reply => reply.choices.map(choice => choice.id));
  }

  choiceStartingWith(prefix: string): string {
    const found = this.choiceIds().find(id => id.startsWith(prefix));
    if (!found) throw new Error(`Nenhum botão com prefixo ${prefix} em ${this.choiceIds()}`);
    return found;
  }

  async state(): Promise<OrderState | null> {
    const state = await this.repository.loadOrder(this.phone);
    if (state?.cycleId) this.cycles.add(state.cycleId);
    return state;
  }

  cycleIds(): string[] {
    return [...this.cycles];
  }

  async together(utterances: Utterance[]): Promise<ReplyView[]> {
    const before = this.sentToPhone().length;
    const readBefore = this.whatsapp.read.length;
    await Promise.all(
      utterances.map(item =>
        this.post(
          'say' in item
            ? textWebhook(item.say, this.newMessageId(), this.phone)
            : choiceWebhook(item.tap, this.newMessageId(), this.phone),
        ),
      ),
    );
    await this.settle(readBefore + utterances.length - 1, before + 1, false);
    await this.stable();
    this.last = this.sentToPhone().slice(before).map(viewOf);
    return this.last;
  }

  async expireOrder(): Promise<void> {
    await this.repository.clearOrder(this.phone);
  }

  async cleanup(): Promise<void> {
    if (this.messageIds.length > 0) {
      await this.redis.del(...this.messageIds.map(id => `${INBOUND_PREFIX}:${id}`));
    }
  }

  private newMessageId(): string {
    const id = `wamid.e2e.${randomUUID()}`;
    this.messageIds.push(id);
    return id;
  }

  private sentToPhone(): FakeSentMessage[] {
    return this.whatsapp.sent.filter(sent => sent.to === this.phone);
  }

  private async post(payload: unknown): Promise<void> {
    const raw = JSON.stringify(payload);
    await this.request
      .post(WEBHOOK_PATH)
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signPayload(raw, WHATSAPP_SECRET))
      .send(raw)
      .expect(200);
  }

  private async settle(readAtLeast: number, sentAtLeast: number, silent: boolean): Promise<void> {
    if (silent) await new Promise(resolve => setTimeout(resolve, SILENT_GRACE_MS));
    await vi.waitFor(
      async () => {
        if (this.whatsapp.read.length < readAtLeast + 1) throw new Error('Mensagem ainda não lida');
        if (!silent && this.sentToPhone().length < sentAtLeast) {
          throw new Error('Nenhuma resposta ainda');
        }
        if ((await this.redis.exists(`${LOCK_PREFIX}:${this.phone}`)) === 1) {
          throw new Error('Telefone ainda processando');
        }
      },
      { timeout: SETTLE_TIMEOUT_MS, interval: 25 },
    );
  }

  private async stable(): Promise<void> {
    let sent = -1;
    let quietSince = Date.now();
    while (Date.now() - quietSince < STABLE_MS) {
      const locked = (await this.redis.exists(`${LOCK_PREFIX}:${this.phone}`)) === 1;
      const count = this.sentToPhone().length;
      if (locked || count !== sent) quietSince = Date.now();
      sent = count;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }

  private async deliver(payload: unknown, options: SayOptions): Promise<ReplyView[]> {
    const before = this.sentToPhone().length;
    const readBefore = this.whatsapp.read.length;
    await this.post(payload);
    await this.settle(readBefore, before + 1, options.silent === true);
    this.last = this.sentToPhone().slice(before).map(viewOf);
    return this.last;
  }
}
