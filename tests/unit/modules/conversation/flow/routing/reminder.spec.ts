import type { OrderState } from 'src/modules/conversation/flow/flow.types';
import { msg } from 'src/modules/conversation/flow/messages/messages';
import { text } from 'src/modules/conversation/flow/messages/replies';
import {
  QUESTION_NUDGE_AFTER_MS,
  REMINDER_AFTER_MS,
  reminderFor,
} from 'src/modules/conversation/flow/routing/reminder';
import { describe, expect, it } from 'vitest';
import { createFakeTools } from '../../../../../support/modules/conversation/flow/testing/fake-tools';

const at = (time: string) => new Date(`2026-10-21T${time}:00-03:00`).toISOString();

function idle(state: Partial<OrderState>, lastInboundAt = at('11:49')): OrderState {
  return { step: 'choosePayment', customer: { id: 1, name: 'Maria' }, lastInboundAt, ...state };
}

describe('reminderFor', () => {
  it('lembra depois de 10 minutos', () => {
    expect(REMINDER_AFTER_MS).toBe(600_000);
  });

  it('manda o lembrete e a pergunta da etapa com botões', async () => {
    const state = idle({});
    const result = await reminderFor(state, createFakeTools());

    expect(result?.replies[0]).toEqual(text(msg.reminder));
    expect(result?.replies[1].type).toBe('buttons');
    expect(result?.state?.remindedFor).toBe(state.lastInboundAt);
    expect(result?.state?.step).toBe('choosePayment');
  });

  it('nada antes dos 10 min', async () => {
    expect(await reminderFor(idle({}, at('11:51')), createFakeTools())).toBeNull();
  });

  it('nada sem horário da última mensagem', async () => {
    expect(
      await reminderFor({ step: 'choosePayment', customer: {} }, createFakeTools()),
    ).toBeNull();
  });

  it('nada em creatingSale', async () => {
    expect(await reminderFor(idle({ step: 'creatingSale' }), createFakeTools())).toBeNull();
  });

  it('um lembrete por período parado', async () => {
    const state = idle({});
    expect(
      await reminderFor({ ...state, remindedFor: state.lastInboundAt }, createFakeTools()),
    ).toBeNull();
  });

  it('no modo dúvida avisa aos 2 min 30 s com a pergunta da etapa', async () => {
    expect(QUESTION_NUDGE_AFTER_MS).toBe(150_000);
    const since = new Date(new Date(at('12:00')).getTime() - 150_000).toISOString();
    const state = idle({ questionModeSince: since }, since);
    const result = await reminderFor(state, createFakeTools());

    expect(result?.replies[0]).toEqual(text(msg.questionNudge));
    expect(result?.replies[1].type).toBe('buttons');
    expect(result?.state?.questionModeSince).toBeUndefined();
    expect(result?.state?.remindedFor).toBeUndefined();
    expect(result?.state?.step).toBe('choosePayment');
  });

  it('no modo dúvida nada antes de 2 min 30 s', async () => {
    const since = new Date(new Date(at('12:00')).getTime() - 149_000).toISOString();
    expect(
      await reminderFor(idle({ questionModeSince: since }, since), createFakeTools()),
    ).toBeNull();
  });

  it('aviso do modo dúvida sai uma vez e encerra o modo', async () => {
    const since = new Date(new Date(at('12:00')).getTime() - 200_000).toISOString();
    const tools = createFakeTools();
    const first = await reminderFor(idle({ questionModeSince: since }, since), tools);
    expect(first?.state).not.toBeNull();
    expect(await reminderFor(first?.state as OrderState, tools)).toBeNull();
  });

  it('lembra também em confirmCpf e saleFailed', async () => {
    const identity = await reminderFor(idle({ step: 'confirmCpf' }), createFakeTools());
    expect(identity?.replies).toEqual([text(msg.reminder), text(msg.askFullCpf)]);

    const failed = await reminderFor(idle({ step: 'saleFailed' }), createFakeTools());
    expect(failed?.replies[0]).toEqual(text(msg.reminder));
    expect(failed?.replies[1]).toMatchObject({ type: 'buttons', body: msg.saleFailed });
  });
});
