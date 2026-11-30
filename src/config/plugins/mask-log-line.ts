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

function redactParsed(line: string, redact: (value: unknown) => unknown): string {
  try {
    return `${JSON.stringify(redact(JSON.parse(line)))}${line.endsWith('\n') ? '\n' : ''}`;
  } catch {
    return line;
  }
}

export function maskLogLine(line: string, redact: (value: unknown) => unknown): string {
  return redactParsed(line, redact).replace(JSON_STRING, maskLiteral);
}
