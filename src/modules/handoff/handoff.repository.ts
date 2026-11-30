import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { RedisService } from 'src/infra/cache/redis.service';
import { errorName } from 'src/utils/error-name';
import { DAY_SECONDS } from 'src/utils/time/duration';
import type { DeskContact, DeskThread, HandoffState } from './contracts/handoff.types';

export const HANDOFF_PREFIX = 'handoff:state';
export const THREAD_PREFIX = 'handoff:thread';
export const CONTACT_PREFIX = 'handoff:contact';
export const DESK_EVENT_PREFIX = 'handoff:desk-event';
export const QUEUE_SNAPSHOT_PREFIX = 'metrics:queue-snapshot';

const STATE_TTL_SECONDS = 7 * DAY_SECONDS;
const THREAD_TTL_SECONDS = 7 * DAY_SECONDS;
const CONTACT_TTL_SECONDS = 30 * DAY_SECONDS;
const DESK_EVENT_TTL_SECONDS = DAY_SECONDS;

@Injectable()
export class HandoffRepository {
  constructor(
    private readonly cache: RedisService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(HandoffRepository.name);
  }

  getState(phone: string): Promise<HandoffState | null> {
    return this.cache.get<HandoffState>({ prefix: HANDOFF_PREFIX, key: phone });
  }

  saveState(phone: string, state: HandoffState): Promise<void> {
    return this.cache.set({
      prefix: HANDOFF_PREFIX,
      key: phone,
      value: state,
      ttl: STATE_TTL_SECONDS,
    });
  }

  clearState(phone: string): Promise<void> {
    return this.cache.delete({ prefix: HANDOFF_PREFIX, key: phone });
  }

  async listStates(): Promise<HandoffState[]> {
    const keys = await this.cache.scanKeys(HANDOFF_PREFIX);
    const states: HandoffState[] = [];
    for (const fullKey of keys) {
      const key = fullKey.slice(HANDOFF_PREFIX.length + 1);
      const state = await this.cache.get<HandoffState>({ prefix: HANDOFF_PREFIX, key });
      if (state) states.push(state);
    }
    return states;
  }

  claimQueueSnapshot(ttlSeconds: number): Promise<boolean> {
    return this.cache.setIfAbsent({
      prefix: QUEUE_SNAPSHOT_PREFIX,
      key: 'tick',
      value: 1,
      ttl: ttlSeconds,
    });
  }

  getThread(phone: string): Promise<DeskThread | null> {
    return this.cache.get<DeskThread>({ prefix: THREAD_PREFIX, key: phone });
  }

  saveThread(phone: string, thread: DeskThread): Promise<void> {
    return this.cache.set({
      prefix: THREAD_PREFIX,
      key: phone,
      value: thread,
      ttl: THREAD_TTL_SECONDS,
    });
  }

  clearThread(phone: string): Promise<void> {
    return this.cache.delete({ prefix: THREAD_PREFIX, key: phone });
  }

  getContact(phone: string): Promise<DeskContact | null> {
    return this.cache.get<DeskContact>({ prefix: CONTACT_PREFIX, key: phone });
  }

  saveContact(phone: string, contact: DeskContact): Promise<void> {
    return this.cache.set({
      prefix: CONTACT_PREFIX,
      key: phone,
      value: contact,
      ttl: CONTACT_TTL_SECONDS,
    });
  }

  clearContact(phone: string): Promise<void> {
    return this.cache.delete({ prefix: CONTACT_PREFIX, key: phone });
  }

  async claimDeskMessage(messageId: number): Promise<boolean> {
    try {
      return await this.cache.setIfAbsent({
        prefix: DESK_EVENT_PREFIX,
        key: String(messageId),
        value: 1,
        ttl: DESK_EVENT_TTL_SECONDS,
      });
    } catch (error) {
      this.logger.error(
        { component: 'handoff', error: errorName(error), messageId },
        'Falha ao registrar evento do Chatwoot; processando sem deduplicação',
      );
      return true;
    }
  }

  releaseDeskMessage(messageId: number): Promise<void> {
    return this.cache.delete({ prefix: DESK_EVENT_PREFIX, key: String(messageId) });
  }
}
