import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { HIDDEN_CPF, hideCpfs } from 'src/utils/personal-data/cpf';
import type { DeskInbound } from '../contracts/handoff.types';
import { HandoffRepository } from '../handoff.repository';
import { HandoffActiveStateService } from '../lifecycle/handoff-active-state.service';
import { DeskGateway } from './desk.gateway';
import { isGone, warnDesk } from './desk-errors';

export interface TurnRecord {
  phone: string;
  name?: string;
  inbound: DeskInbound;
  sensitive: boolean;
  botMessages: string[];
  newCycle: boolean;
  ended: boolean;
  saleId?: number;
}

export type ForwardResult = 'delivered' | 'desk_disabled' | 'no_active_conversation' | 'failed';

const UNSUPPORTED_LABELS: Record<string, string> = {
  audio: 'áudio',
  image: 'imagem',
  video: 'vídeo',
  document: 'documento',
  sticker: 'figurinha',
  location: 'localização',
};

function deskText(inbound: DeskInbound, sensitive: boolean): string {
  if (sensitive) return HIDDEN_CPF;
  switch (inbound.type) {
    case 'text':
      return hideCpfs(inbound.text);
    case 'choice':
      return hideCpfs(inbound.title);
    case 'unsupported': {
      const label = inbound.originalType ? UNSUPPORTED_LABELS[inbound.originalType] : undefined;
      return `[cliente enviou ${label ?? 'mensagem não suportada'}]`;
    }
  }
}

@Injectable()
export class DeskMirrorService {
  constructor(
    private readonly repo: HandoffRepository,
    private readonly desk: DeskGateway,
    private readonly active: HandoffActiveStateService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(DeskMirrorService.name);
  }

  async forwardToAgent(phone: string, inbound: DeskInbound): Promise<ForwardResult> {
    if (!this.desk.enabled) return 'desk_disabled';
    try {
      const state = await this.active.load(phone);
      if (!state) return 'no_active_conversation';
      await this.desk.postIncoming(state.conversationId, deskText(inbound, false));
      return 'delivered';
    } catch (error) {
      await this.forgetIfGone(phone, error);
      this.warn(phone, error, 'Falha ao repassar mensagem ao atendente');
      return 'failed';
    }
  }

  async recordTurn(turn: TurnRecord): Promise<void> {
    if (!this.desk.enabled) return;
    try {
      await this.retryIfGone(turn.phone, () => this.mirrorTurn(turn));
    } catch (error) {
      this.warn(turn.phone, error, 'Falha ao espelhar a conversa no Chatwoot');
    }
  }

  async mirrorOutgoing(phone: string, texts: string[]): Promise<void> {
    if (!this.desk.enabled) return;
    try {
      const thread = await this.repo.getThread(phone);
      if (!thread) return;
      for (const text of texts) {
        await this.desk.postOutgoing(thread.conversationId, hideCpfs(text));
      }
    } catch (error) {
      await this.forgetIfGone(phone, error);
      this.warn(phone, error, 'Falha ao espelhar o lembrete no Chatwoot');
    }
  }

  async ensureThread(phone: string, name?: string): Promise<number> {
    const thread = await this.repo.getThread(phone);
    if (thread) return thread.conversationId;
    const cached = await this.repo.getContact(phone);
    const contact = await this.desk.ensureContact(phone, name, cached);
    if (contact !== cached) await this.repo.saveContact(phone, contact);
    const conversationId = await this.desk.openConversation(contact);
    await this.repo.saveThread(phone, { conversationId });
    return conversationId;
  }

  async retryIfGone<T>(phone: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (!isGone(error)) throw error;
      this.warn(phone, error, 'Conversa não existe mais no Chatwoot; abrindo outra');
      await this.forgetDesk(phone);
      return run();
    }
  }

  async forgetIfGone(phone: string, error: unknown): Promise<void> {
    if (!isGone(error)) return;
    await this.forgetDesk(phone).catch((forgetError: unknown) =>
      this.warn(
        phone,
        forgetError,
        'Falha ao limpar o estado do Chatwoot de uma conversa removida',
      ),
    );
  }

  private warn(phone: string, error: unknown, message: string): void {
    warnDesk(this.logger, phone, error, message);
  }

  private async mirrorTurn(turn: TurnRecord): Promise<void> {
    const { phone } = turn;
    const state = await this.active.load(phone);
    if (!state && turn.newCycle) await this.resolveStaleThread(phone);
    const conversationId = state?.conversationId ?? (await this.ensureThread(phone, turn.name));
    await this.desk.postIncoming(conversationId, deskText(turn.inbound, turn.sensitive));
    for (const message of turn.botMessages) {
      await this.desk.postOutgoing(conversationId, hideCpfs(message));
    }
    if (turn.ended && !state) {
      await this.desk.setStatus(conversationId, 'resolved');
      await this.repo.clearThread(phone);
    }
  }

  private async resolveStaleThread(phone: string): Promise<void> {
    const thread = await this.repo.getThread(phone);
    if (!thread) return;
    try {
      await this.desk.setStatus(thread.conversationId, 'resolved');
    } catch (error) {
      this.warn(phone, error, 'Falha ao resolver a conversa antiga');
    }
    await this.repo.clearThread(phone);
  }

  private async forgetDesk(phone: string): Promise<void> {
    await this.repo.clearState(phone);
    await this.repo.clearThread(phone);
    await this.repo.clearContact(phone);
  }
}
