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

const PHONE_IN_TEXT = /(?<!\d)\d{10,15}(?!\d)/g;

export function maskPhonesInText(text: string): string {
  return text.replace(PHONE_IN_TEXT, maskPhone);
}
