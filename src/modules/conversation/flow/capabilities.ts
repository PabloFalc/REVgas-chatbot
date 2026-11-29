import { keyWords } from './question-invite';

const YOU = '(?:voce|vc|vcs|voces)';
const NOUN = '(?:duvidas?|perguntas?|assuntos?)';

const PATTERNS = [
  new RegExp(`\\bo que ${YOU} (?:sabe|consegue|pode)\\b`),
  new RegExp(`\\b(?:quais|que) (?:tipos? de )?${NOUN}\\b`),
  /\bsobre o que (?:eu )?(?:posso|da pra|consigo)\b/,
];

const ABOUT_WHAT = /\bsobre o que\b/g;
const ABOUT = /\bsobre\b/;

export function isCapabilitiesQuestion(text: string): boolean {
  const normalized = keyWords(text);
  if (!normalized || ABOUT.test(normalized.replace(ABOUT_WHAT, ''))) return false;
  return PATTERNS.some(pattern => pattern.test(normalized));
}
