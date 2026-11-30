export function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();
}

export function truncate(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

export function firstName(name: string | null | undefined): string | null {
  const first = (name ?? '').trim().split(/\s+/)[0];
  if (!first || !/\p{L}/u.test(first)) return null;
  return first.toLowerCase().replace(/(^|[-'])(\p{L})/gu, (_, edge: string, letter: string) => {
    return `${edge}${letter.toUpperCase()}`;
  });
}
