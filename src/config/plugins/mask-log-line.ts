import { randomUUID } from 'node:crypto';
import { maskPiiInText } from 'src/utils/personal-data/mask';

const JSON_STRING = /"(?:[^"\\]|\\.)*"/g;

function maskLiteral(literal: string): string {
  if (!/\d/.test(literal)) return literal;
  try {
    return JSON.stringify(maskPiiInText(JSON.parse(literal) as string));
  } catch {
    return literal;
  }
}

const JSON_TOKEN = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

function shieldBigInts(line: string, originals: string[], nonce: string): string {
  return line.replace(JSON_TOKEN, token => {
    if (token.startsWith('"') || !/^-?\d+$/.test(token) || Number.isSafeInteger(Number(token))) {
      return token;
    }
    originals.push(token);
    return `"__big_int_${nonce}_${originals.length - 1}__"`;
  });
}

function redactParsed(line: string, redact: (value: unknown) => unknown): string {
  const originals: string[] = [];
  const nonce = randomUUID();
  const placeholder = new RegExp(`"__big_int_${nonce}_(\\d+)__"`, 'g');
  try {
    const masked = JSON.stringify(redact(JSON.parse(shieldBigInts(line, originals, nonce))));
    const restored = masked.replace(placeholder, (_, index) => originals[Number(index)]);
    return `${restored}${line.endsWith('\n') ? '\n' : ''}`;
  } catch {
    return line;
  }
}

export function maskLogLine(line: string, redact: (value: unknown) => unknown): string {
  return redactParsed(line, redact).replace(JSON_STRING, maskLiteral);
}
