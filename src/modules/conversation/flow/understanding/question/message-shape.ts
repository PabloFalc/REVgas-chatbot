import type { Interpretation } from 'src/modules/assistant/contracts/assistant.types';
import { normalizeText } from 'src/utils/text';
import { isCapabilitiesQuestion } from './capabilities';
import { isQuestionInvite } from './question-invite';

const ORDER_WORDS = new Set([
  'quero',
  'queria',
  'manda',
  'mande',
  'pedir',
  'pedido',
  'botijao',
  'botijoes',
  'gas',
  'agua',
  'pix',
  'cartao',
  'credito',
  'debito',
  'dinheiro',
  'entrega',
  'entregar',
  'endereco',
  'casa',
  'rua',
]);

const NUMERIC_ONLY = /^[\d\s.,\-/R$]*$/i;
const LETTERS = /\p{L}{2,}/u;
const GREETING_ONLY = /^(?:(?:oi|ola|bom dia|boa tarde|boa noite|opa|eai|e ai|menu)(?:\s+|$))+$/;
const INVITE: Interpretation = { intent: 'question', topic: 'invite', confidence: 1 };
const CAPABILITIES: Interpretation = { intent: 'question', topic: 'capabilities', confidence: 1 };

export function fixedQuestion(text: string): Interpretation | null {
  if (isQuestionInvite(text)) return INVITE;
  if (isCapabilitiesQuestion(text)) return CAPABILITIES;
  return null;
}

function hasOrderWord(text: string): boolean {
  return normalizeText(text)
    .split(/[^a-z0-9]+/)
    .some(word => ORDER_WORDS.has(word));
}

export function looksLikeOrder(text: string): boolean {
  return /\d/.test(text) || hasOrderWord(text);
}

export function shouldInterpret(text: string): boolean {
  return !NUMERIC_ONLY.test(text) && LETTERS.test(text);
}

export function isGreetingOnly(text: string): boolean {
  const words = normalizeText(text)
    .replace(/[^a-z]+/g, ' ')
    .trim();
  return GREETING_ONLY.test(words);
}
