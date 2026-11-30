import { describe, expect, it } from 'vitest';
import type { HandoffState } from 'src/modules/handoff/contracts/handoff.types';
import {
  isExpired,
  toActive,
  toOpening,
  toQueued,
  touchAgent,
  withQueueReply,
} from 'src/modules/handoff/lifecycle/handoff-state';

const HOUR_MS = 3_600_000;
const NOW = new Date('2026-11-09T10:00:00.000Z');
const HANDOFF_ID = '0b6f6c1e-2d1c-4e53-9a43-5b1f1f3e7a10';

function hoursAgo(hours: number): string {
  return new Date(NOW.getTime() - hours * HOUR_MS).toISOString();
}

function queued(overrides: Partial<HandoffState> = {}): HandoffState {
  return {
    status: 'queued',
    conversationId: 20,
    reason: 'customer_request',
    since: hoursAgo(1),
    requestedAt: hoursAgo(1),
    handoffId: HANDOFF_ID,
    ...overrides,
  };
}

describe('handoff-state', () => {
  describe('isExpired', () => {
    it.each([
      ['fila com 72 h', { since: hoursAgo(72) }, false],
      ['fila com 73 h', { since: hoursAgo(73) }, true],
      ['ativo com atendente há 24 h', { status: 'active', lastAgentAt: hoursAgo(24) }, false],
      ['ativo com atendente há 25 h', { status: 'active', lastAgentAt: hoursAgo(25) }, true],
      ['ativo sem lastAgentAt usa since', { status: 'active', since: hoursAgo(25) }, true],
    ] as const)('%s', (_label, partial, expected) => {
      expect(isExpired(queued(partial as Partial<HandoffState>), NOW)).toBe(expected);
    });
  });

  describe('toOpening', () => {
    it('grava requestedAt igual a since e inclui cycleId só quando existe', () => {
      const base = { conversationId: 20, reason: 'emergency', now: NOW, handoffId: HANDOFF_ID };
      expect(toOpening({ ...base, reason: 'emergency' })).toEqual({
        status: 'opening',
        conversationId: 20,
        reason: 'emergency',
        since: NOW.toISOString(),
        requestedAt: NOW.toISOString(),
        handoffId: HANDOFF_ID,
      });
      expect(toOpening({ ...base, reason: 'emergency', cycleId: 'c1' }).cycleId).toBe('c1');
    });
  });

  describe('toQueued', () => {
    it('promove a tentativa preservando os demais campos', () => {
      const attempt = queued({ status: 'opening', handoffId: HANDOFF_ID });
      expect(toQueued(attempt)).toEqual({ ...attempt, status: 'queued' });
    });

    it('tentativa de abertura expira como a fila', () => {
      expect(isExpired(queued({ status: 'opening', since: hoursAgo(73) }), NOW)).toBe(true);
      expect(isExpired(queued({ status: 'opening', since: hoursAgo(71) }), NOW)).toBe(false);
    });
  });

  describe('toActive', () => {
    it('assumir preserva requestedAt e handoffId e grava assumedAt', () => {
      const active = toActive(queued({ requestedAt: hoursAgo(2) }), NOW, HANDOFF_ID);
      expect(active).toMatchObject({
        status: 'active',
        since: NOW.toISOString(),
        requestedAt: hoursAgo(2),
        handoffId: HANDOFF_ID,
        assumedAt: NOW.toISOString(),
        lastAgentAt: NOW.toISOString(),
      });
    });

    it('usa since como requestedAt quando o estado antigo não tem', () => {
      const previous = queued({ requestedAt: undefined, since: hoursAgo(3) });
      expect(toActive(previous, NOW, HANDOFF_ID).requestedAt).toBe(hoursAgo(3));
    });
  });

  it('touchAgent só atualiza lastAgentAt', () => {
    const active = toActive(queued(), NOW, HANDOFF_ID);
    const later = new Date(NOW.getTime() + HOUR_MS);
    expect(touchAgent(active, later)).toEqual({ ...active, lastAgentAt: later.toISOString() });
  });

  it('withQueueReply soma uma resposta sem alterar o resto', () => {
    const once = withQueueReply(queued());
    expect(once.queueReplies).toBe(1);
    expect(withQueueReply(once)).toEqual({ ...once, queueReplies: 2 });
  });
});
