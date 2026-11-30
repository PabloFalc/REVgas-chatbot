import {
  mapWhatsappError,
  WhatsappResponseError,
  WhatsappUnknownOutcomeError,
} from '../../core/errors/whatsapp/whatsapp.errors';
import { maskPhone } from '../../utils/personal-data/mask';
import { FailureQueue } from '../testing/failure-queue';
import type { WhatsappLogger } from './cloud-api-whatsapp.client';
import {
  buttonsPayload,
  listPayload,
  type MessagePayload,
  type MessageType,
  textPayload,
} from './messages/messages.payload';
import type {
  ButtonsMessage,
  ListMessage,
  SentMessage,
  TextMessage,
} from './messages/messages.schemas';
import type { WhatsappClient } from './whatsapp.client';

export type WhatsappFailureKind =
  | 'timeout'
  | 'network'
  | 'unauthorized'
  | 'rate_limited'
  | 'rejected'
  | 'server_error'
  | 'invalid_schema';

const STATUS_BY_KIND: Partial<Record<WhatsappFailureKind, number>> = {
  unauthorized: 401,
  rate_limited: 429,
  rejected: 400,
  server_error: 503,
};

function failureFor(kind: WhatsappFailureKind, operation: 'send' | 'read'): Error {
  switch (kind) {
    case 'timeout':
      return new WhatsappUnknownOutcomeError(
        operation === 'send'
          ? 'Envio ao WhatsApp expirou; não se sabe se a mensagem saiu'
          : 'Falha de rede ao marcar mensagem como lida',
      );
    case 'network':
      return new WhatsappUnknownOutcomeError(
        operation === 'send'
          ? 'Falha de rede no envio ao WhatsApp; não se sabe se a mensagem saiu'
          : 'Falha de rede ao marcar mensagem como lida',
      );
    case 'invalid_schema':
      return new WhatsappResponseError('Resposta do WhatsApp fora do formato esperado', 200);
    default:
      return mapWhatsappError(STATUS_BY_KIND[kind] as number, {});
  }
}

export interface FakeSentMessage {
  id: string;
  type: MessageType;
  to: string;
  body: Record<string, unknown>;
}

export type FakeWhatsappOptions = {
  logger?: WhatsappLogger;
  logContent?: boolean;
};

function preview(payload: MessagePayload): string | undefined {
  const body = payload.body as {
    text?: { body?: string };
    interactive?: { body?: { text?: string } };
  };
  return body.text?.body ?? body.interactive?.body?.text;
}

export class FakeWhatsappClient implements WhatsappClient {
  readonly sent: FakeSentMessage[] = [];
  readonly read: string[] = [];
  private sequence = 0;
  private readonly failures = new FailureQueue<WhatsappFailureKind>();

  constructor(private readonly options: FakeWhatsappOptions = {}) {}

  async sendText(message: TextMessage): Promise<SentMessage> {
    return await this.record(textPayload(message));
  }

  async sendButtons(message: ButtonsMessage): Promise<SentMessage> {
    return await this.record(buttonsPayload(message));
  }

  async sendList(message: ListMessage): Promise<SentMessage> {
    return await this.record(listPayload(message));
  }

  async markAsRead(messageId: string): Promise<void> {
    this.maybeFail('read');
    this.read.push(messageId);
  }

  failNext(kind: WhatsappFailureKind = 'server_error', times = 1): void {
    this.failures.failNext(kind, times);
  }

  clearFailures(): void {
    this.failures.clearFailures();
  }

  clear(): void {
    this.sent.length = 0;
    this.read.length = 0;
    this.failures.clearFailures();
  }

  private maybeFail(operation: 'send' | 'read'): void {
    const kind = this.failures.take();
    if (kind) {
      throw failureFor(kind, operation);
    }
  }

  private async record(payload: MessagePayload): Promise<SentMessage> {
    this.maybeFail('send');
    this.sequence += 1;
    const id = `wamid.fake.${this.sequence}`;
    this.sent.push({ id, type: payload.type, to: payload.to, body: payload.body });
    this.options.logger?.info(
      {
        component: 'whatsapp',
        mode: 'fake',
        type: payload.type,
        to: maskPhone(payload.to),
        ...(this.options.logContent ? { preview: preview(payload) } : {}),
      },
      'whatsapp fake send',
    );
    return { id };
  }
}
