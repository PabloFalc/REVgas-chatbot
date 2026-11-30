import { wordsOf } from './option-match';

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
