import { parseMoney } from 'src/utils/money';
import { normalizeText } from 'src/utils/text';

const CHANGE_FILLERS = new Set(['reais', 'real', 'pra', 'para', 'troco', 'de', 'o', 'os', 'e']);

const MONEY_TEXT = /^\s*(?:r\$)?[\s\d.,]*$/i;
const MONEY_TOKEN = /^\d[\d.,]*$/;

export function parseChange(raw: string): number | null {
  if (MONEY_TEXT.test(raw)) {
    const tokens = raw.replace(/r\$/gi, ' ').trim().split(/\s+/).filter(Boolean);
    return tokens.length === 1 ? parseMoney(tokens[0]) : null;
  }
  const words = normalizeText(raw)
    .replace(/r\$/g, ' ')
    .split(/\s+/)
    .filter(word => word && !CHANGE_FILLERS.has(word));
  if (words.length !== 1 || !MONEY_TOKEN.test(words[0])) return null;
  return parseMoney(words[0]);
}

export function splitChange(raw: string): { head: string; tail: string } | null {
  const at = raw.search(/\btroco\b/i);
  if (at <= 0) return null;
  return parseChange(raw.slice(at)) === null
    ? null
    : { head: raw.slice(0, at), tail: raw.slice(at) };
}
