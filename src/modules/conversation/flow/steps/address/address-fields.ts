import type { AddressDraft, AddressField } from 'src/modules/address/contracts/address.types';
import type { OrderState, StepResult } from '../../flow.types';
import { msg } from '../../messages/messages';
import { text } from '../../messages/replies';

export const CEP_PATTERN = /^\s*\d{5}-?\d{3}\s*$/;
const NUMBER_PATTERN = /^(\d{1,5}(?!\d)[a-zA-Z]?)\s*[,-]?\s*(.*)$/;
const NUMBER_PREFIX = /^(?:n[º°o]?\.?|num\.?|n[uú]mero|é|eh)\s*:?\s*(?=\d)/i;
const NUMBER_LABEL = /^(casa|lote)\s+(?=\d)/i;
const UNIT_LABEL = /^(?:apto|apartamento|ap)\.?\s+(?=\d)/i;
const PHONE_PATTERN = /^\s*(?:\+?55\s*)?\(?\d{2}\)?\s*9?\s*\d{4}[-.\s]?\d{4}\s*$/;
const WORD_PATTERN = /[\p{L}\p{N}]/u;
const NO_NUMBER_PATTERN = /^\s*s\s*\/?\s*n\s*$/i;

export function splitNumber(value: string): { number: string; complement: string } | null {
  if (UNIT_LABEL.test(value)) return null;
  const bare = value.replace(NUMBER_PREFIX, '').replace(NUMBER_LABEL, '');
  if (CEP_PATTERN.test(bare) || PHONE_PATTERN.test(bare)) return null;
  const match = NUMBER_PATTERN.exec(bare);
  if (!match) return null;
  const complement = match[2].trim();
  return { number: match[1], complement: WORD_PATTERN.test(complement) ? complement : '' };
}

export function unitOnly(state: OrderState, draft: AddressDraft, raw: string): StepResult | null {
  const value = raw.trim();
  if (!UNIT_LABEL.test(value)) return null;
  const unit = value.replace(/\s+/g, ' ');
  const complement = [draft.complement, unit].filter(Boolean).join(', ');
  return {
    state: {
      ...state,
      step: 'askAddressField',
      missingField: 'number',
      draftAddress: { ...draft, complement },
    },
    replies: [text(msg.askNumberAfterUnit(unit))],
  };
}

export function applyField(
  draft: AddressDraft,
  field: AddressField,
  raw: string,
): AddressDraft | null {
  const value = raw.trim();
  if (!value) return null;
  if (field !== 'number') return { ...draft, [field]: value };
  if (NO_NUMBER_PATTERN.test(value)) return { ...draft, number: 'S/N' };
  const split = splitNumber(value);
  if (!split) return null;
  const complement = [draft.complement, split.complement].filter(Boolean).join(', ');
  return { ...draft, number: split.number, ...(complement ? { complement } : {}) };
}
