import { WhatsappError } from 'src/core/errors/whatsapp/whatsapp.errors';
import {
  canRetryLater,
  failureReason,
  isTransient,
} from 'src/modules/conversation/delivery/send-failure';
import { WINDOW_CLOSED_CODE } from 'src/modules/conversation/desk/desk-events.service';
import { describe, expect, it } from 'vitest';

describe('classificação de falha de envio', () => {
  it.each(['unavailable', 'rate_limited', 'unknown_outcome'] as const)(
    'trata %s como transitória e reenviável depois',
    kind => {
      const error = new WhatsappError(kind, 'x');
      expect(isTransient(error)).toBe(true);
      expect(canRetryLater(error)).toBe(true);
    },
  );

  it('rejeição por janela fechada não é transitória, mas guarda o aviso para depois', () => {
    const error = new WhatsappError('rejected', 'x', 400, WINDOW_CLOSED_CODE);
    expect(isTransient(error)).toBe(false);
    expect(canRetryLater(error)).toBe(true);
  });

  it('rejeição com outro código não tenta de novo nem guarda o aviso', () => {
    const error = new WhatsappError('rejected', 'x', 400, 1);
    expect(isTransient(error)).toBe(false);
    expect(canRetryLater(error)).toBe(false);
  });

  it('erro que não é do WhatsApp não é reenviável e vira unexpected', () => {
    expect(isTransient(new Error('x'))).toBe(false);
    expect(canRetryLater(new Error('x'))).toBe(false);
    expect(failureReason(new Error('x'))).toBe('unexpected');
    expect(failureReason(new WhatsappError('rejected', 'x'))).toBe('rejected');
  });
});
