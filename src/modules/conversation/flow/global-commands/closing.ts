import type { IncomingContent } from '../../contracts/conversation.types';
import { wordsOf } from '../understanding/options/option-match';

const THANKS_CORE = new Set([
  'obrigado',
  'obrigada',
  'brigado',
  'brigada',
  'obg',
  'valeu',
  'vlw',
  'tchau',
  'flw',
  'falou',
  'grato',
  'grata',
  'agradeco',
  'ate',
]);

const THANKS_FRAME = new Set([
  'show',
  'blz',
  'beleza',
  'ok',
  'muito',
  'mt',
  'mesmo',
  'ate',
  'mais',
  'logo',
  'depois',
  'tmj',
  'ta',
  'certo',
  'tudo',
  'bem',
  'bom',
  'dia',
  'tarde',
  'noite',
  'abraco',
  'otimo',
  'perfeito',
  'legal',
  'massa',
  'top',
  'de',
  'nada',
  'fechou',
  'e',
  'a',
  'voce',
  'vc',
  'pela',
  'ajuda',
  'atencao',
]);

const ACK_WORDS = new Set([
  'ok',
  'blz',
  'beleza',
  'certo',
  'show',
  'perfeito',
  'top',
  'fechou',
  'otimo',
  'legal',
  'massa',
  'ta',
  'tmj',
]);
const MAX_ACK_WORDS = 3;
const ACK_EMOJI = new Set([
  '👍',
  '🙏',
  '👌',
  '✅',
  '🙌',
  '👏',
  '❤',
  '😊',
  '🙂',
  '😀',
  '😄',
  '😁',
  '😉',
  '🤝',
  '💪',
]);
const EMOJI_MODIFIERS = /\s|\u200d|\ufe0f|[\u{1f3fb}-\u{1f3ff}]/gu;
const MAX_ACK_EMOJI = 3;
const ACK_MEDIA = new Set(['sticker', 'reaction']);

const GIVE_UP_PATTERNS = [
  /^(?:ah |entao |olha |bom )?quero pedir nao$/,
  /^(?:ah |entao |olha |bom )?deixa (?:pra|para) la(?: obrigado)?$/,
  /^(?:ah |entao |olha |bom )?deixa quieto$/,
  /^(?:ah |entao |olha |bom )?nao (?:quero|vou querer|vou pedir|quero pedir) mais$/,
  /^(?:ah |entao |olha |bom )?nao vou (?:querer|pedir)$/,
  /^(?:ah |entao |olha |bom )?nao quero pedir$/,
  /^(?:ah |entao |olha |bom )?desisto(?: do pedido)?$/,
  /^(?:ah |entao |olha |bom )?desisti(?: do pedido)?$/,
  /^(?:ah |entao |olha |bom )?quero desistir(?: do pedido)?$/,
  /^(?:ah |entao |olha |bom )?esquece(?: isso| tudo)?$/,
  /^(?:ah |entao |olha |bom )?esqueca(?: isso| tudo)?$/,
  /^melhor nao$/,
];

const CANCEL_WORD = /^(?:cancelar|cancela|cancelo|cancele)$/;
const PLACED_MARKERS = [
  /\bultimo\b/,
  /\banterior\b/,
  /\bque fiz\b/,
  /\bque eu fiz\b/,
  /\bja fiz\b/,
  /\bja feito\b/,
  /\bontem\b/,
  /\bhoje\b/,
  /\bsemana passada\b/,
  /\bcompra\b/,
  /\bentrega\b/,
  /\bvenda\b/,
  /\bpedido (?:numero |n |num )?\d+\b/,
];
const NEGATION = new Set(['nao', 'nunca', 'nem']);

export function isThanks(raw: string): boolean {
  const words = wordsOf(raw);
  if (words.length === 0 || words.length > 6) return false;
  const hasCore = words.some(word => THANKS_CORE.has(word));
  const allKnown = words.every(word => THANKS_CORE.has(word) || THANKS_FRAME.has(word));
  return hasCore && allKnown;
}

function isAckText(raw: string): boolean {
  const words = wordsOf(raw);
  if (words.length > 0) {
    return words.length <= MAX_ACK_WORDS && words.every(word => ACK_WORDS.has(word));
  }
  const emoji = Array.from(raw.replace(EMOJI_MODIFIERS, ''));
  return emoji.length > 0 && emoji.length <= MAX_ACK_EMOJI && emoji.every(e => ACK_EMOJI.has(e));
}

export function isAcknowledgement(content: IncomingContent): boolean {
  if (content.type === 'text') return isAckText(content.text);
  if (content.type === 'unsupported') return ACK_MEDIA.has(content.originalType ?? '');
  return false;
}

export function isGiveUp(raw: string): boolean {
  const said = wordsOf(raw).join(' ');
  return GIVE_UP_PATTERNS.some(pattern => pattern.test(said));
}

export function cancelKind(raw: string): 'plain' | 'order' | 'placed' | null {
  const words = wordsOf(raw);
  if (words.length > 10 || words.some(word => NEGATION.has(word))) return null;
  if (!words.some(word => CANCEL_WORD.test(word))) return null;
  const said = words.join(' ');
  if (PLACED_MARKERS.some(marker => marker.test(said))) return 'placed';
  if (/\bmeu pedido\b/.test(said)) return 'order';
  return 'plain';
}
