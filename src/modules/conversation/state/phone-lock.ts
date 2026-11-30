import { randomUUID } from 'node:crypto';
import type { PinoLogger } from 'nestjs-pino';
import { errorInfo, type RedisService } from 'src/infra/cache/redis.service';
import { errorName } from 'src/utils/error-name';
import { maskPhone } from 'src/utils/personal-data/mask';
import { MINUTE_SECONDS } from 'src/utils/time/duration';
import { sleep } from 'src/utils/time/sleep';
import { LOCK_PREFIX } from './redis-keys';

const LOCK_TTL_SECONDS = 2 * MINUTE_SECONDS;
const LOCK_RENEW_MS = (LOCK_TTL_SECONDS / 3) * 1000;
const LOCK_RETRY_MS = 250;
const LOCK_MAX_WAIT_MS = 120_000;

export type LockOutcome<T> = { ran: true; value: T } | { ran: false };

export class PhoneLock {
  private readonly renewers = new Set<() => void>();

  constructor(
    private readonly cache: RedisService,
    private readonly logger: PinoLogger,
  ) {}

  stopRenewing(): void {
    for (const stop of [...this.renewers]) stop();
  }

  async tryLock<T>(phone: string, work: () => Promise<T>): Promise<LockOutcome<T>> {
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

  async withLock<T>(phone: string, work: () => Promise<T>): Promise<LockOutcome<T>> {
    const deadline = Date.now() + LOCK_MAX_WAIT_MS;
    while (true) {
      const outcome = await this.tryLock(phone, work);
      if (outcome.ran || Date.now() >= deadline) return outcome;
      await sleep(LOCK_RETRY_MS);
    }
  }
}
