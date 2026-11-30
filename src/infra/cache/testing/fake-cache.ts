import { vi } from 'vitest';
import type { CacheGetParams, CacheSetParams, ICacheClient } from '../cache-client.interface';

export type FakeClock = {
  now(): number;
  advance(ms: number): void | Promise<void>;
};

export function createManualClock(start = 0): FakeClock {
  let current = start;
  return {
    now: () => current,
    advance: ms => {
      current += ms;
    },
  };
}

const timerClock: FakeClock = {
  now: () => Date.now(),
  advance: async ms => {
    await vi.advanceTimersByTimeAsync(ms);
  },
};

type Entry = { value: string; expiresAt: number | null };

const NO_EXPIRY = -1;
const MISSING = -2;

export class FakeCache implements ICacheClient {
  private readonly entries = new Map<string, Entry>();
  private readonly schedules = new Map<string, Map<string, number>>();

  constructor(private readonly clock: FakeClock) {}

  async advance(ms: number): Promise<void> {
    await this.clock.advance(ms);
  }

  async ttl(params: CacheGetParams): Promise<number> {
    const entry = this.live(this.idOf(params.key, params.prefix));
    if (!entry) return MISSING;
    if (entry.expiresAt === null) return NO_EXPIRY;
    return Math.ceil((entry.expiresAt - this.clock.now()) / 1000);
  }

  async get<T>(params: CacheGetParams): Promise<T | null> {
    const entry = this.live(this.idOf(params.key, params.prefix));
    return entry ? (JSON.parse(entry.value) as T) : null;
  }

  async set(params: CacheSetParams): Promise<void> {
    this.entries.set(this.idOf(params.key, params.prefix), {
      value: JSON.stringify(params.value),
      expiresAt: this.expiryFor(params.ttl),
    });
  }

  async setIfAbsent(params: CacheSetParams): Promise<boolean> {
    const id = this.idOf(params.key, params.prefix);
    if (this.live(id)) return false;
    this.entries.set(id, {
      value: JSON.stringify(params.value),
      expiresAt: this.expiryFor(params.ttl),
    });
    return true;
  }

  async exists(params: CacheGetParams): Promise<boolean> {
    return this.live(this.idOf(params.key, params.prefix)) !== undefined;
  }

  async delete(params: CacheGetParams): Promise<void> {
    this.entries.delete(this.idOf(params.key, params.prefix));
  }

  async deleteIfEquals(params: CacheGetParams & { value: unknown }): Promise<boolean> {
    const id = this.idOf(params.key, params.prefix);
    const entry = this.live(id);
    if (!entry || entry.value !== JSON.stringify(params.value)) return false;
    this.entries.delete(id);
    return true;
  }

  async expireIfEquals(params: CacheGetParams & { value: unknown; ttl: number }): Promise<boolean> {
    const entry = this.live(this.idOf(params.key, params.prefix));
    if (!entry || entry.value !== JSON.stringify(params.value)) return false;
    entry.expiresAt = this.expiryFor(params.ttl);
    return true;
  }

  async setKeepTtl(params: CacheGetParams & { value: unknown }): Promise<void> {
    const entry = this.live(this.idOf(params.key, params.prefix));
    if (entry) entry.value = JSON.stringify(params.value);
  }

  async increment(params: CacheGetParams & { ttl: number }): Promise<number> {
    const id = this.idOf(params.key, params.prefix);
    const entry = this.live(id);
    const count = (entry ? Number(entry.value) : 0) + 1;
    const expiresAt =
      !entry || entry.expiresAt === null ? this.expiryFor(params.ttl) : entry.expiresAt;
    this.entries.set(id, { value: String(count), expiresAt });
    return count;
  }

  async scheduleAdd(params: { set: string; member: string; at: number }): Promise<void> {
    this.schedule(params.set).set(params.member, params.at);
  }

  async scheduleDue(params: {
    set: string;
    upTo: number;
    limit: number;
  }): Promise<{ member: string; at: number }[]> {
    return [...this.schedule(params.set)]
      .filter(([, at]) => at <= params.upTo)
      .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
      .slice(0, params.limit)
      .map(([member, at]) => ({ member, at }));
  }

  async scheduleClaim(params: { set: string; member: string; at: number }): Promise<boolean> {
    const members = this.schedule(params.set);
    if (members.get(params.member) !== params.at) return false;
    members.delete(params.member);
    return true;
  }

  async scheduleRemove(params: { set: string; member: string }): Promise<void> {
    this.schedule(params.set).delete(params.member);
  }

  async clear(prefix: string): Promise<void> {
    for (const id of await this.scanKeys(prefix)) {
      this.entries.delete(id);
      this.schedules.delete(id);
    }
  }

  async scanKeys(prefix: string): Promise<string[]> {
    const wanted = `${prefix}:`;
    const ids = new Set([...this.entries.keys(), ...this.schedules.keys()]);
    return [...ids].filter(id => id.startsWith(wanted) && this.isPresent(id));
  }

  withPrefix(prefix: string): ICacheClient {
    return {
      get: params => this.get({ ...params, prefix }),
      set: params => this.set({ ...params, prefix }),
      setIfAbsent: params => this.setIfAbsent({ ...params, prefix }),
      exists: params => this.exists({ ...params, prefix }),
      deleteIfEquals: params => this.deleteIfEquals({ ...params, prefix }),
      delete: params => this.delete({ ...params, prefix }),
      clear: () => this.clear(prefix),
    };
  }

  private isPresent(id: string): boolean {
    return this.live(id) !== undefined || (this.schedules.get(id)?.size ?? 0) > 0;
  }

  private schedule(set: string): Map<string, number> {
    let members = this.schedules.get(set);
    if (!members) {
      members = new Map();
      this.schedules.set(set, members);
    }
    return members;
  }

  private expiryFor(ttl?: number): number | null {
    return ttl ? this.clock.now() + ttl * 1000 : null;
  }

  private live(id: string): Entry | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    if (entry.expiresAt !== null && entry.expiresAt <= this.clock.now()) {
      this.entries.delete(id);
      return undefined;
    }
    return entry;
  }

  private idOf(key: string, prefix?: string): string {
    return prefix ? `${prefix}:${key}` : key;
  }
}

export function createFakeCache(options: { clock?: FakeClock } = {}): FakeCache {
  return new FakeCache(options.clock ?? timerClock);
}
