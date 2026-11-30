import { maskPiiInText } from 'src/utils/mask';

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
const BIG_INT_PLACEHOLDER = /"__big_int_(\d+)__"/g;

function shieldBigInts(line: string, originals: string[]): string {
  return line.replace(JSON_TOKEN, token => {
    if (token.startsWith('"') || !/^-?\d+$/.test(token) || Number.isSafeInteger(Number(token))) {
      return token;
    }
    originals.push(token);
    return `"__big_int_${originals.length - 1}__"`;
  });
}

function redactParsed(line: string, redact: (value: unknown) => unknown): string {
  const originals: string[] = [];
  try {
    const masked = JSON.stringify(redact(JSON.parse(shieldBigInts(line, originals))));
    const restored = masked.replace(BIG_INT_PLACEHOLDER, (_, index) => originals[Number(index)]);
    return `${restored}${line.endsWith('\n') ? '\n' : ''}`;
  } catch {
    return line;
  }
}

export function maskLogLine(line: string, redact: (value: unknown) => unknown): string {
  return redactParsed(line, redact).replace(JSON_STRING, maskLiteral);
}
