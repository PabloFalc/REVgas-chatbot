import { randomUUID } from 'node:crypto';
import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { errorInfo, RedisService } from 'src/infra/cache/redis.service';
import { DAY_SECONDS, HOUR_SECONDS, MINUTE_SECONDS } from 'src/utils/duration';
import { errorName } from 'src/utils/error-name';
import { maskPhone } from 'src/utils/mask';
import { sleep } from 'src/utils/sleep';
import type { SaleNotice } from './contracts/conversation.types';
import { MAX_CPF_ATTEMPTS, type OrderState } from './flow/flow.types';

export const INBOUND_PREFIX = 'whatsapp:inbound';
export const ORDER_PREFIX = 'conversation:order';
export const LOCK_PREFIX = 'conversation:lock';
export const IDENTITY_PREFIX = 'conversation:identity';
export const CPF_ATTEMPTS_PREFIX = 'conversation:cpf-attempts';
export const BLOCKED_PREFIX = 'conversation:cpf-blocked';
export const MISUNDERSTOOD_PREFIX = 'conversation:misunderstood';
export const OFFENSE_PREFIX = 'conversation:offense';
export const EMERGENCY_PREFIX = 'conversation:emergency';
export const SALE_NOTICE_PREFIX = 'conversation:sale-notice';
export const RECENT_SALE_PREFIX = 'conversation:recent-sale';
export const REMINDER_SET = 'conversation:reminders';
export { MAX_CPF_ATTEMPTS };

const IDENTITY_TTL_SECONDS = 7 * DAY_SECONDS;
const CPF_WINDOW_SECONDS = HOUR_SECONDS;
const BLOCK_TTL_SECONDS = HOUR_SECONDS;
const MISUNDERSTOOD_TTL_SECONDS = 15 * MINUTE_SECONDS;
const OFFENSE_TTL_SECONDS = HOUR_SECONDS;
const INBOUND_TTL_SECONDS = DAY_SECONDS;
const ORDER_TTL_SECONDS = 15 * MINUTE_SECONDS;
const SALE_NOTICE_TTL_SECONDS = DAY_SECONDS;
const EMERGENCY_TTL_SECONDS = 10 * MINUTE_SECONDS;
const RECENT_SALE_TTL_SECONDS = 10 * MINUTE_SECONDS;
const LOCK_TTL_SECONDS = 2 * MINUTE_SECONDS;
const LOCK_RENEW_MS = (LOCK_TTL_SECONDS / 3) * 1000;
const LOCK_RETRY_MS = 250;
const LOCK_MAX_WAIT_MS = 120_000;

export type LockOutcome<T> = { ran: true; value: T } | { ran: false };

@Injectable()
export class ConversationRepository implements OnModuleDestroy {
  private readonly renewers = new Set<() => void>();

  constructor(
    private readonly cache: RedisService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ConversationRepository.name);
  }

  onModuleDestroy(): void {
    for (const stop of [...this.renewers]) stop();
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

  verifiedCustomer(phone: string): Promise<number | null> {
    return this.cache.get<number>({ prefix: IDENTITY_PREFIX, key: phone });
  }

  async markVerified(phone: string, customerId: number): Promise<void> {
    await this.cache.set({
      prefix: IDENTITY_PREFIX,
      key: phone,
      value: customerId,
      ttl: IDENTITY_TTL_SECONDS,
    });
    await this.cache.delete({ prefix: CPF_ATTEMPTS_PREFIX, key: phone });
    this.logger.info(
      { component: 'conversation', from: maskPhone(phone) },
      'Identidade confirmada',
    );
  }

  async registerCpfMismatch(phone: string): Promise<number> {
    const attempts = await this.cache.increment({
      prefix: CPF_ATTEMPTS_PREFIX,
      key: phone,
      ttl: CPF_WINDOW_SECONDS,
    });
    this.logger.warn(
      { component: 'conversation', from: maskPhone(phone), attempts },
      'CPF não confere',
    );
    if (attempts >= MAX_CPF_ATTEMPTS) {
      await this.cache.set({
        prefix: BLOCKED_PREFIX,
        key: phone,
        value: 1,
        ttl: BLOCK_TTL_SECONDS,
      });
      this.logger.warn(
        { component: 'conversation', from: maskPhone(phone) },
        'Telefone bloqueado por tentativas de CPF',
      );
    }
    return attempts;
  }

  registerMisunderstood(phone: string): Promise<number> {
    return this.cache.increment({
      prefix: MISUNDERSTOOD_PREFIX,
      key: phone,
      ttl: MISUNDERSTOOD_TTL_SECONDS,
    });
  }

  async resetMisunderstood(phone: string): Promise<void> {
    await this.cache.delete({ prefix: MISUNDERSTOOD_PREFIX, key: phone });
  }

  registerOffense(phone: string): Promise<number> {
    return this.cache.increment({ prefix: OFFENSE_PREFIX, key: phone, ttl: OFFENSE_TTL_SECONDS });
  }

  isBlocked(phone: string): Promise<boolean> {
    return this.cache.exists({ prefix: BLOCKED_PREFIX, key: phone });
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

  async tryPhoneLock<T>(phone: string, work: () => Promise<T>): Promise<LockOutcome<T>> {
    const token = randomUUID();
    const acquired = await this.cache.setIfAbsent({
      prefix: LOCK_PREFIX,
      key: phone,
      value: token,
      ttl: LOCK_TTL_SECONDS,
    });
    if (!acquired) return { ran: false };
    const stopRenewing = this.keepLockAlive(phone, token);
    try {
      return { ran: true, value: await work() };
    } finally {
      stopRenewing();
      await this.releaseLock(phone, token);
    }
  }

  private async releaseLock(phone: string, token: string): Promise<void> {
    try {
      await this.cache.deleteIfEquals({ prefix: LOCK_PREFIX, key: phone, value: token });
    } catch (error) {
      this.logger.error(
        { component: 'conversation', from: maskPhone(phone), error: errorInfo(error) },
        'Falha ao liberar o lock do telefone; ele expira pelo TTL',
      );
    }
  }

  private keepLockAlive(phone: string, token: string): () => void {
    let renewing = false;
    let stopped = false;
    const stop = () => {
      stopped = true;
      clearInterval(timer);
      this.renewers.delete(stop);
    };
    const timer = setInterval(async () => {
      if (renewing) return;
      renewing = true;
      try {
        const renewed = await this.cache.expireIfEquals({
          prefix: LOCK_PREFIX,
          key: phone,
          value: token,
          ttl: LOCK_TTL_SECONDS,
        });
        if (stopped) return;
        if (!renewed) {
          stop();
          this.logger.error(
            { component: 'conversation', from: maskPhone(phone) },
            'Lock do telefone perdido durante o turno; o turno segue sem exclusão mútua',
          );
        }
      } catch (error) {
        if (stopped) return;
        this.logger.warn(
          { component: 'conversation', from: maskPhone(phone), errorName: errorName(error) },
          'Falha ao renovar o lock do telefone; nova tentativa no próximo ciclo',
        );
      } finally {
        renewing = false;
      }
    }, LOCK_RENEW_MS);
    timer.unref();
    this.renewers.add(stop);
    return stop;
  }

  async withPhoneLock<T>(phone: string, work: () => Promise<T>): Promise<LockOutcome<T>> {
    const deadline = Date.now() + LOCK_MAX_WAIT_MS;
    while (true) {
      const outcome = await this.tryPhoneLock(phone, work);
      if (outcome.ran || Date.now() >= deadline) return outcome;
      await sleep(LOCK_RETRY_MS);
    }
  }
}
