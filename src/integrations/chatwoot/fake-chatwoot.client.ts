import { ChatwootError, mapChatwootError } from '../../core/errors/chatwoot/chatwoot.errors';
import { FailureQueue } from '../testing/failure-queue';
import type {
  ChatwootClient,
  ChatwootContact,
  ConversationPriority,
  ConversationStatus,
} from './chatwoot.client';

export type ChatwootFailureKind =
  | 'timeout'
  | 'network'
  | 'unauthorized'
  | 'not_found'
  | 'rejected'
  | 'server_error'
  | 'invalid_schema';

const STATUS_BY_KIND: Partial<Record<ChatwootFailureKind, number>> = {
  unauthorized: 401,
  not_found: 404,
  rejected: 422,
  server_error: 503,
};

function failureFor(kind: ChatwootFailureKind, read: boolean): ChatwootError {
  switch (kind) {
    case 'timeout':
      return read
        ? new ChatwootError('unavailable', 'Chatwoot indisponível')
        : new ChatwootError(
            'unknown_outcome',
            'Chamada ao Chatwoot expirou; não se sabe se foi aplicada',
          );
    case 'network':
      return read
        ? new ChatwootError('unavailable', 'Chatwoot indisponível')
        : new ChatwootError(
            'unknown_outcome',
            'Falha de rede na chamada ao Chatwoot; não se sabe se foi aplicada',
          );
    case 'invalid_schema':
      return new ChatwootError('response', 'Resposta do Chatwoot fora do formato esperado', 200);
    default:
      return mapChatwootError(STATUS_BY_KIND[kind] as number);
  }
}

export interface FakeChatwootMessage {
  id: number;
  content: string;
  type: 'incoming' | 'outgoing';
  private: boolean;
}

export interface FakeChatwootConversation {
  id: number;
  contactId: number;
  status: ConversationStatus;
  labels: string[];
  priority: ConversationPriority | null;
  messages: FakeChatwootMessage[];
}

export class FakeChatwootClient implements ChatwootClient {
  readonly contacts: ChatwootContact[] = [];
  readonly conversations = new Map<number, FakeChatwootConversation>();
  private nextId = 1;
  private readonly failures = new FailureQueue<ChatwootFailureKind>();
  private readonly inboxId: number;

  constructor(options: { inboxId?: number } = {}) {
    this.inboxId = options.inboxId ?? 1;
  }

  failNext(kind: ChatwootFailureKind = 'server_error', times = 1): void {
    this.failures.failNext(kind, times);
  }

  clearFailures(): void {
    this.failures.clearFailures();
  }

  clear(): void {
    this.contacts.length = 0;
    this.conversations.clear();
    this.nextId = 1;
    this.failures.clearFailures();
  }

  async findContact(identifier: string): Promise<ChatwootContact | null> {
    this.maybeFail(true);
    return this.contacts.find(contact => contact.identifier === identifier) ?? null;
  }

  async createContact(input: {
    name: string;
    identifier: string;
    phoneNumber: string;
    sourceId: string;
  }): Promise<{ contactId: number; sourceId: string }> {
    this.maybeFail();
    const id = this.nextId++;
    this.contacts.push({
      id,
      identifier: input.identifier,
      sourceIds: { [this.inboxId]: input.sourceId },
    });
    return { contactId: id, sourceId: input.sourceId };
  }

  async createContactInbox(contactId: number, sourceId: string): Promise<{ sourceId: string }> {
    this.maybeFail();
    const contact = this.contacts.find(item => item.id === contactId);
    if (!contact) {
      throw new ChatwootError('not_found', 'Contato não encontrado', 404);
    }
    contact.sourceIds[this.inboxId] = sourceId;
    return { sourceId };
  }

  async createConversation(input: {
    contactId: number;
    sourceId: string;
    status: ConversationStatus;
  }): Promise<{ id: number }> {
    this.maybeFail();
    const id = this.nextId++;
    this.conversations.set(id, {
      id,
      contactId: input.contactId,
      status: input.status,
      labels: [],
      priority: null,
      messages: [],
    });
    return { id };
  }

  async createMessage(
    conversationId: number,
    input: { content: string; type: 'incoming' | 'outgoing'; private?: boolean },
  ): Promise<{ id: number }> {
    this.maybeFail();
    const conversation = this.conversation(conversationId);
    const id = this.nextId++;
    conversation.messages.push({
      id,
      content: input.content,
      type: input.type,
      private: input.private ?? false,
    });
    return { id };
  }

  async setStatus(conversationId: number, status: ConversationStatus): Promise<void> {
    this.maybeFail();
    this.conversation(conversationId).status = status;
  }

  async setLabels(conversationId: number, labels: string[]): Promise<void> {
    this.maybeFail();
    this.conversation(conversationId).labels = [...labels];
  }

  async setPriority(conversationId: number, priority: ConversationPriority): Promise<void> {
    this.maybeFail();
    this.conversation(conversationId).priority = priority;
  }

  private conversation(id: number): FakeChatwootConversation {
    const conversation = this.conversations.get(id);
    if (!conversation) {
      throw new ChatwootError('not_found', 'Conversa não encontrada', 404);
    }
    return conversation;
  }

  private maybeFail(read = false): void {
    const kind = this.failures.take();
    if (kind) {
      throw failureFor(kind, read);
    }
  }
}
