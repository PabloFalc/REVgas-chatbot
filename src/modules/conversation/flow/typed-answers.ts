import { wordsOf } from 'src/utils/option-match';

const MAX_TYPED_QUANTITY = 99;

const YES_CORE = new Set([
  'sim',
  's',
  'ss',
  'isso',
  'pode',
  'ok',
  'okay',
  'claro',
  'confirmo',
  'confirmado',
  'certo',
  'correto',
  'exato',
  'exatamente',
  'positivo',
  'uhum',
  'aham',
  'beleza',
  'blz',
  'fechado',
  'fechou',
  'perfeito',
  'quero',
]);

const YES_FRAME = new Set([
  'mesmo',
  'ser',
  'por',
  'favor',
  'pfv',
  'pf',
  'ai',
  'ta',
  'e',
  'o',
  'a',
  'com',
  'certeza',
  'ctz',
  'vai',
  'sim',
  'esta',
  'tudo',
]);

const NO_CORE = new Set(['nao', 'n', 'nn', 'negativo', 'nunca', 'nem', 'nope']);

const NO_FRAME = new Set([
  'quero',
  'preciso',
  'precisa',
  'obrigado',
  'obrigada',
  'brigado',
  'brigada',
  'por',
  'favor',
  'pfv',
  'agora',
  'esta',
  'e',
  'isso',
  'assim',
  'ai',
  'pode',
  'mais',
  'vou',
  'vai',
  'querer',
  'ta',
  'certo',
  'obg',
]);

const SKIP_WORDS = new Set(['sem', 'nenhum', 'nenhuma', 'nada', 'pular', 'pula', 'dispenso']);
const SKIP_FRAME = new Set(['troco', 'obrigado', 'obrigada', 'precisa', 'preciso', 'mais']);

const NUMBER_WORDS = new Map([
  ['um', 1],
  ['uma', 1],
  ['dois', 2],
  ['duas', 2],
  ['tres', 3],
  ['quatro', 4],
  ['cinco', 5],
  ['seis', 6],
  ['sete', 7],
  ['oito', 8],
  ['nove', 9],
  ['dez', 10],
]);

const QUANTITY_FRAME = new Set([
  'quero',
  'queria',
  'gostaria',
  'vou',
  'levar',
  'pegar',
  'mandar',
  'manda',
  'me',
  'de',
  'do',
  'da',
  'botijao',
  'botijoes',
  'unidade',
  'unidades',
  'gas',
  'e',
  'so',
  'apenas',
  'somente',
  'mais',
  'por',
  'favor',
  'pfv',
  'pf',
  'ai',
  'pra',
  'para',
  'mim',
  'eu',
  'tambem',
  'quantidade',
  'qtd',
  'seria',
  'serao',
  'sao',
  'o',
  'a',
]);

const OWN_ADDRESS_PHRASES = [
  /\bmeu endereco\b/,
  /\bmesmo endereco\b/,
  /\bmesma casa\b/,
  /\bendereco de sempre\b/,
  /\bendereco cadastrado\b/,
  /\bendereco salvo\b/,
  /\bminha casa\b/,
  /\baqui em casa\b/,
  /\bo de sempre\b/,
  /\bde sempre\b/,
  /\besse mesmo\b/,
  /\besse endereco\b/,
];

const OTHER_ADDRESS_WORDS = new Set(['outro', 'outra', 'novo', 'nova', 'diferente']);
const OTHER_ADDRESS = new RegExp(`\\b(?:${[...OTHER_ADDRESS_WORDS].join('|')})\\b`);

function allIn(words: string[], ...sets: Set<string>[]): boolean {
  return words.every(word => sets.some(set => set.has(word)));
}

export function yesNo(raw: string): 'yes' | 'no' | null {
  const words = wordsOf(raw);
  if (words.length === 0) return null;
  if (words.some(word => NO_CORE.has(word))) {
    return allIn(words, NO_CORE, NO_FRAME) ? 'no' : null;
  }
  const core = words.some(word => YES_CORE.has(word));
  return core && allIn(words, YES_CORE, YES_FRAME) ? 'yes' : null;
}

export function isSkip(raw: string): boolean {
  if (yesNo(raw) === 'no') return true;
  const words = wordsOf(raw);
  if (!words.some(word => SKIP_WORDS.has(word) || NO_CORE.has(word))) return false;
  if (words.some(word => word === 'precisa' || word === 'preciso') && !words.includes('nao')) {
    return false;
  }
  return allIn(words, SKIP_WORDS, SKIP_FRAME, NO_CORE);
}

export function parseQuantity(raw: string): number | null {
  if (/[-+]\s*\d/.test(raw)) return null;
  const words = wordsOf(raw);
  const numbers = words.filter(word => /^\d+$/.test(word) || NUMBER_WORDS.has(word));
  if (numbers.length !== 1) return null;
  const rest = words.filter(word => word !== numbers[0]);
  if (!rest.every(word => QUANTITY_FRAME.has(word))) return null;
  const value = NUMBER_WORDS.get(numbers[0]) ?? Number(numbers[0]);
  return Number.isInteger(value) && value >= 1 && value <= MAX_TYPED_QUANTITY ? value : null;
}

export function mentionsOwnAddress(raw: string): boolean {
  const said = wordsOf(raw).join(' ');
  if (OTHER_ADDRESS.test(said)) return false;
  return OWN_ADDRESS_PHRASES.some(phrase => phrase.test(said));
}

const OWN_ADDRESS_ANCHORS = new Set([
  'esse',
  'essa',
  'mesmo',
  'mesma',
  'endereco',
  'casa',
  'sempre',
]);
const OWN_ADDRESS_FRAME = new Set([
  ...OWN_ADDRESS_ANCHORS,
  'meu',
  'minha',
  'de',
  'o',
  'a',
  'no',
  'na',
  'ai',
  'aqui',
  'la',
  'pra',
  'para',
  'por',
  'favor',
  'pfv',
  'e',
  'sim',
  'isso',
  'pode',
  'ser',
  'quero',
  'entrega',
  'entregar',
  'manda',
  'mande',
]);

export function isOwnAddressAnswer(raw: string): boolean {
  const words = wordsOf(raw);
  if (words.length === 0 || words.some(word => OTHER_ADDRESS_WORDS.has(word))) return false;
  if (!words.every(word => OWN_ADDRESS_FRAME.has(word))) return false;
  return words.some(word => OWN_ADDRESS_ANCHORS.has(word));
}
