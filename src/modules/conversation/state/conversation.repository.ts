import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { errorInfo, RedisService } from 'src/infra/cache/redis.service';
import { maskPhone } from 'src/utils/personal-data/mask';
import type { SaleNotice } from '../contracts/conversation.types';
import { MAX_CPF_ATTEMPTS, type OrderState } from '../flow/flow.types';
import { IdentityRepository } from './identity.repository';
import { type LockOutcome, PhoneLock } from './phone-lock';
import {
  BLOCKED_PREFIX,
  CPF_ATTEMPTS_PREFIX,
  EMERGENCY_PREFIX,
  EMERGENCY_TTL_SECONDS,
  IDENTITY_PREFIX,
  INBOUND_PREFIX,
  INBOUND_TTL_SECONDS,
  LOCK_PREFIX,
  MISUNDERSTOOD_PREFIX,
  OFFENSE_PREFIX,
  ORDER_PREFIX,
  ORDER_TTL_SECONDS,
  RECENT_SALE_PREFIX,
  RECENT_SALE_TTL_SECONDS,
  REMINDER_SET,
  SALE_NOTICE_PREFIX,
  SALE_NOTICE_TTL_SECONDS,
} from './redis-keys';

export type { LockOutcome };
export {
  BLOCKED_PREFIX,
  CPF_ATTEMPTS_PREFIX,
  EMERGENCY_PREFIX,
  IDENTITY_PREFIX,
  INBOUND_PREFIX,
  LOCK_PREFIX,
  MAX_CPF_ATTEMPTS,
  MISUNDERSTOOD_PREFIX,
  OFFENSE_PREFIX,
  ORDER_PREFIX,
  RECENT_SALE_PREFIX,
  REMINDER_SET,
  SALE_NOTICE_PREFIX,
};

@Injectable()
export class ConversationRepository extends IdentityRepository implements OnModuleDestroy {
  private readonly lock: PhoneLock;

  constructor(cache: RedisService, logger: PinoLogger) {
    super(cache, logger);
    this.logger.setContext(ConversationRepository.name);
    this.lock = new PhoneLock(cache, logger);
  }

  onModuleDestroy(): void {
    this.lock.stopRenewing();
  }

  async claimMessage(messageId: string): Promise<boolean> {
    try {
      return await this.cache.setIfAbsent({
        prefix: INBOUND_PREFIX,
        key: messageId,
        value: 1,
        ttl: INBOUND_TTL_SECONDS,
      });
    } catch (error) {
      this.logger.error(
        { component: 'conversation', err: error },
        'Falha ao registrar mensagem recebida; processando sem deduplicação',
      );
      return true;
    }
  }

  async releaseMessage(messageId: string): Promise<void> {
    try {
      await this.cache.delete({ prefix: INBOUND_PREFIX, key: messageId });
    } catch (error) {
      this.logger.error(
        { component: 'conversation', err: error },
        'Falha ao liberar a mensagem recebida; a reentrega pode ser ignorada',
      );
    }
  }

  async claimEmergencyNotice(phone: string): Promise<boolean> {
    try {
      return await this.cache.setIfAbsent({
        prefix: EMERGENCY_PREFIX,
        key: phone,
        value: 1,
        ttl: EMERGENCY_TTL_SECONDS,
      });
    } catch (error) {
      this.logger.error(
        { component: 'conversation', from: maskPhone(phone), error: errorInfo(error) },
        'Falha ao registrar a instrução de emergência; enviando mesmo assim',
      );
      return true;
    }
  }

  async releaseEmergencyNotice(phone: string): Promise<void> {
    try {
      await this.cache.delete({ prefix: EMERGENCY_PREFIX, key: phone });
    } catch (error) {
      this.logger.error(
        { component: 'conversation', from: maskPhone(phone), error: errorInfo(error) },
        'Falha ao liberar a instrução de emergência; o reenvio pode esperar a janela',
      );
    }
  }

  loadOrder(phone: string): Promise<OrderState | null> {
    return this.cache.get<OrderState>({ prefix: ORDER_PREFIX, key: phone });
  }

  async saveOrder(phone: string, state: OrderState): Promise<void> {
    await this.cache.set({
      prefix: ORDER_PREFIX,
      key: phone,
      value: state,
      ttl: ORDER_TTL_SECONDS,
    });
  }

  async clearOrder(phone: string): Promise<void> {
    await this.cache.delete({ prefix: ORDER_PREFIX, key: phone });
  }

  async saveSaleNotice(phone: string, notice: SaleNotice): Promise<void> {
    await this.cache.set({
      prefix: SALE_NOTICE_PREFIX,
      key: phone,
      value: notice,
      ttl: SALE_NOTICE_TTL_SECONDS,
    });
  }

  loadSaleNotice(phone: string): Promise<SaleNotice | null> {
    return this.cache.get<SaleNotice>({ prefix: SALE_NOTICE_PREFIX, key: phone });
  }

  async clearSaleNotice(phone: string): Promise<void> {
    await this.cache.delete({ prefix: SALE_NOTICE_PREFIX, key: phone });
  }

  async markRecentSale(phone: string): Promise<void> {
    await this.cache.set({
      prefix: RECENT_SALE_PREFIX,
      key: phone,
      value: 1,
      ttl: RECENT_SALE_TTL_SECONDS,
    });
  }

  hasRecentSale(phone: string): Promise<boolean> {
    return this.cache.exists({ prefix: RECENT_SALE_PREFIX, key: phone });
  }

  async saveOrderKeepingTtl(phone: string, state: OrderState): Promise<void> {
    await this.cache.setKeepTtl({ prefix: ORDER_PREFIX, key: phone, value: state });
  }

  async scheduleReminder(phone: string, at: Date): Promise<void> {
    await this.cache.scheduleAdd({ set: REMINDER_SET, member: phone, at: at.getTime() });
  }

  async cancelReminder(phone: string): Promise<void> {
    await this.cache.scheduleRemove({ set: REMINDER_SET, member: phone });
  }

  async dueReminders(now: Date, limit = 50): Promise<{ phone: string; at: number }[]> {
    const due = await this.cache.scheduleDue({
      set: REMINDER_SET,
      upTo: now.getTime(),
      limit,
    });
    return due.map(({ member, at }) => ({ phone: member, at }));
  }

  claimReminder(phone: string, at: number): Promise<boolean> {
    return this.cache.scheduleClaim({ set: REMINDER_SET, member: phone, at });
  }

  tryPhoneLock<T>(phone: string, work: () => Promise<T>): Promise<LockOutcome<T>> {
    return this.lock.tryLock(phone, work);
  }

  withPhoneLock<T>(phone: string, work: () => Promise<T>): Promise<LockOutcome<T>> {
    return this.lock.withLock(phone, work);
  }
}
