import type { PinoLogger } from 'nestjs-pino';
import type { RedisService } from 'src/infra/cache/redis.service';
import { maskPhone } from 'src/utils/personal-data/mask';
import { MAX_CPF_ATTEMPTS } from '../flow/flow.types';
import {
  BLOCK_TTL_SECONDS,
  BLOCKED_PREFIX,
  CPF_ATTEMPTS_PREFIX,
  CPF_WINDOW_SECONDS,
  IDENTITY_PREFIX,
  IDENTITY_TTL_SECONDS,
  MISUNDERSTOOD_PREFIX,
  MISUNDERSTOOD_TTL_SECONDS,
  OFFENSE_PREFIX,
  OFFENSE_TTL_SECONDS,
} from './redis-keys';

export class IdentityRepository {
  constructor(
    protected readonly cache: RedisService,
    protected readonly logger: PinoLogger,
  ) {}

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
}
