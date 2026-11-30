import type { PinoLogger } from 'nestjs-pino';
import { FakeChatwootClient } from 'src/integrations/chatwoot/fake-chatwoot.client';
import type {
  DeskContact,
  DeskThread,
  HandoffState,
} from 'src/modules/handoff/contracts/handoff.types';
import { DeskGateway } from 'src/modules/handoff/desk/desk.gateway';
import { DeskMirrorService, type TurnRecord } from 'src/modules/handoff/desk/desk-mirror.service';
import { DeskNoticesService } from 'src/modules/handoff/desk/desk-notices.service';
import type { HandoffRepository } from 'src/modules/handoff/handoff.repository';
import { HandoffService } from 'src/modules/handoff/handoff.service';
import { HandoffActiveStateService } from 'src/modules/handoff/lifecycle/handoff-active-state.service';
import type { BotEventsRepository } from 'src/modules/metrics/bot-events.repository';
import type { ServiceWindow } from 'src/utils/time/service-hours';
import { mockOf } from '../../../testing/mock-of';

export const PHONE = '5585999990000';
export const NOW = new Date('2026-11-09T10:00:00-03:00');
export const CPF_DIGITS = /\d{11}|\d{3}\.\d{3}\.\d{3}-\d{2}/;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const CYCLE_ID = '0b6f6c1e-2d1c-4e53-9a43-5b1f1f3e7a10';

function memoryRepository() {
  const states = new Map<string, HandoffState>();
  const threads = new Map<string, DeskThread>();
  const contacts = new Map<string, DeskContact>();
  const claimed = new Set<number>();
  const repo = mockOf<HandoffRepository>()({
    getState: async (phone: string) => states.get(phone) ?? null,
    saveState: async (phone: string, state: HandoffState) => {
      states.set(phone, state);
    },
    clearState: async (phone: string) => {
      states.delete(phone);
    },
    listStates: async () => [...states.values()],
    getThread: async (phone: string) => threads.get(phone) ?? null,
    saveThread: async (phone: string, thread: DeskThread) => {
      threads.set(phone, thread);
    },
    clearThread: async (phone: string) => {
      threads.delete(phone);
    },
    getContact: async (phone: string) => contacts.get(phone) ?? null,
    saveContact: async (phone: string, contact: DeskContact) => {
      contacts.set(phone, contact);
    },
    clearContact: async (phone: string) => {
      contacts.delete(phone);
    },
    claimDeskMessage: async (id: number) => {
      if (claimed.has(id)) return false;
      claimed.add(id);
      return true;
    },
  });
  return { repo, states, threads, contacts };
}

type LogEntry = { fields: unknown; message?: string };

function deskWithFakeClient(disabled?: boolean) {
  const client = new FakeChatwootClient({ inboxId: 1 });
  const desk = new DeskGateway(disabled ? null : client, {
    mode: disabled ? 'off' : 'fake',
    baseUrl: '',
    timeoutMs: 1,
    inboxId: 1,
  });
  return { client, desk };
}

function recordingLogger() {
  const warnings: LogEntry[] = [];
  const errors: LogEntry[] = [];
  const logger = mockOf<PinoLogger>()({
    setContext: () => undefined,
    warn: (fields: unknown, message?: string) => {
      warnings.push({ fields, message });
    },
    error: (fields: unknown, message?: string) => {
      errors.push({ fields, message });
    },
  });
  return { logger, warnings, errors };
}

function recordingEvents() {
  const recorded: Parameters<BotEventsRepository['record']>[0][] = [];
  let onRecord: (() => void) | undefined;
  const onEventRecorded = (hook: () => void) => {
    onRecord = hook;
  };
  const events = mockOf<BotEventsRepository>()({
    record: event => {
      onRecord?.();
      recorded.push(event);
    },
  });
  return { events, recorded, onEventRecorded };
}

function manualClock(start: Date) {
  let current = start;
  const clock = { now: () => current };
  const advance = (ms: number) => {
    current = new Date(current.getTime() + ms);
  };
  return { clock, advance };
}

export function setup(options: { now?: Date; hours?: ServiceWindow[]; disabled?: boolean } = {}) {
  const { client, desk } = deskWithFakeClient(options.disabled);
  const memory = memoryRepository();
  const { logger, warnings, errors } = recordingLogger();
  const { events, recorded, onEventRecorded } = recordingEvents();
  const { clock, advance } = manualClock(options.now ?? NOW);
  const active = new HandoffActiveStateService(memory.repo, desk, logger, clock, events);
  const mirror = new DeskMirrorService(memory.repo, desk, active, logger);
  const notices = new DeskNoticesService(memory.repo, desk, mirror, active, logger);
  const service = new HandoffService(
    memory.repo,
    desk,
    mirror,
    active,
    notices,
    logger,
    clock,
    options.hours ?? [],
    events,
  );
  return {
    service,
    mirror,
    client,
    warnings,
    errors,
    recorded,
    onEventRecorded,
    advance,
    ...memory,
  };
}

export function turn(overrides: Partial<TurnRecord> = {}): TurnRecord {
  return {
    phone: PHONE,
    name: 'Maria',
    inbound: { type: 'text', text: 'oi' },
    sensitive: false,
    botMessages: ['Olá!'],
    newCycle: false,
    ended: false,
    ...overrides,
  };
}

export function allMessages(client: FakeChatwootClient) {
  return [...client.conversations.values()].flatMap(conversation => conversation.messages);
}

export function minutesAgo(minutes: number): string {
  return new Date(NOW.getTime() - minutes * 60_000).toISOString();
}
