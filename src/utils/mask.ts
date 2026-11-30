export const MASK = '***';

function lastChars(value: unknown, size: number): string {
  return String(value).slice(-size);
}

export function maskPhone(value: unknown): string {
  return String(value).length < 4 ? MASK : `*******${lastChars(value, 4)}`;
}

export function maskDocument(value: unknown): string {
  return String(value).length < 2 ? MASK : `${MASK}${lastChars(value, 2)}`;
}

const UUID_PREFIX = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-';
const PHONE_IN_TEXT = new RegExp(`(?<!\\d|${UUID_PREFIX})\\d{10,15}(?!\\d)`, 'g');
const PHONE_PARENS_IN_TEXT =
  /(?<![\w.-])(?:\+\d{1,3}[ -]?)?\(\d{2}\)[ -]?\d?\d{4}[ -]?\d{4}(?!\d)/g;
const PHONE_SEPARATED_IN_TEXT = /(?<![\w.-])(?:\+\d{1,3}[ -]?)?\d{2}[ -]\d?\d{4}[ -]?\d{4}(?!\d)/g;
const CPF_IN_TEXT = /(?<![\w.-])\d{3}\.\d{3}\.\d{3}-\d{2}(?![\d-])/g;

export function maskPiiInText(text: string): string {
  return text
    .replace(CPF_IN_TEXT, maskDocument)
    .replace(PHONE_PARENS_IN_TEXT, maskPhone)
    .replace(PHONE_SEPARATED_IN_TEXT, maskPhone)
    .replace(PHONE_IN_TEXT, maskPhone);
}
