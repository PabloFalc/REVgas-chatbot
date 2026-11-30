import { normalizeText } from 'src/utils/text';
import type { FlowTools } from '../../flow.types';

const MAX_NAME_LENGTH = 100;
const MAX_NAME_TEXT = 200;

export function parseName(raw: string | null): string | null {
  if (raw === null) return null;
  const words = raw.trim().split(/\s+/).filter(Boolean);
  const name = words.join(' ');
  if (words.length < 2 || name.length > MAX_NAME_LENGTH) return null;
  return words.every(word => /\p{L}/u.test(word)) ? name : null;
}

function wordsOf(value: string): string[] {
  return normalizeText(value)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function writtenIn(name: string, raw: string): boolean {
  const said = new Set(wordsOf(raw));
  return wordsOf(name).every(word => said.has(word));
}

export async function nameFromText(raw: string, tools: FlowTools): Promise<string | null> {
  if (raw.trim().length > MAX_NAME_TEXT) return null;
  const reading = await tools.readName(raw);
  if (reading === null) return parseName(raw);
  if (!reading.isPersonName || reading.name === null) return null;
  const name = parseName(reading.name);
  return name && writtenIn(name, raw) ? name : null;
}
