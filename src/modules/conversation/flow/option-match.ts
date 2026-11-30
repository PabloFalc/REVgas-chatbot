import { normalizeText } from 'src/utils/text';

export interface OptionSpec {
  id: string;
  labels: string[];
  ordinal?: boolean;
}

export type OptionMatch =
  | { kind: 'match'; id: string }
  | { kind: 'ambiguous'; ids: string[] }
  | { kind: 'none' };

const NONE: OptionMatch = { kind: 'none' };
const MAX_CONTENT_WORDS = 6;
const MAX_ORDINAL = 99;

const ORDINAL_WORDS = new Map([
  ['primeiro', 1],
  ['primeira', 1],
  ['segundo', 2],
  ['segunda', 2],
  ['terceiro', 3],
  ['terceira', 3],
  ['quarto', 4],
  ['quarta', 4],
  ['quinto', 5],
  ['quinta', 5],
  ['sexto', 6],
  ['sexta', 6],
  ['setimo', 7],
  ['setima', 7],
  ['oitavo', 8],
  ['oitava', 8],
  ['nono', 9],
  ['nona', 9],
  ['decimo', 10],
  ['decima', 10],
]);

const ORDINAL_FRAME = new Set([
  'a',
  'o',
  'na',
  'no',
  'pela',
  'pelo',
  'numero',
  'num',
  'n',
  'opcao',
  'de',
  'do',
  'da',
  'pra',
  'para',
]);

const FILLER = new Set([
  'quero',
  'queria',
  'gostaria',
  'vou',
  'vai',
  'pode',
  'ser',
  'seria',
  'fica',
  'ficar',
  'prefiro',
  'escolho',
  'pegar',
  'pego',
  'levar',
  'levo',
  'manda',
  'mande',
  'mandar',
  'me',
  'eu',
  'um',
  'uma',
  'uns',
  'umas',
  'o',
  'a',
  'os',
  'as',
  'de',
  'do',
  'da',
  'dos',
  'das',
  'no',
  'na',
  'nos',
  'nas',
  'pelo',
  'pela',
  'em',
  'com',
  'por',
  'pra',
  'para',
  'favor',
  'pfv',
  'pf',
  'pagar',
  'pago',
  'paga',
  'pagamento',
  'forma',
  'opcao',
  'numero',
  'num',
  'gas',
  'botijao',
  'botijoes',
  'kg',
  'kgs',
  'quilo',
  'quilos',
  'unidade',
  'unidades',
  'e',
  'ai',
  'entao',
  'ta',
  'mesmo',
  'mesma',
  'esse',
  'essa',
  'este',
  'esta',
  'isso',
  'acho',
  'que',
  'melhor',
  'so',
  'apenas',
  'somente',
  'tambem',
]);

export function wordsOf(raw: string): string[] {
  return normalizeText(raw)
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .split(' ')
    .filter(Boolean);
}

function distance(a: string, b: string): number {
  const rows: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [
    i,
    ...new Array<number>(b.length).fill(0),
  ]);
  for (let j = 1; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
      }
    }
  }
  return rows[a.length][b.length];
}

function sameWord(said: string, known: string): boolean {
  if (said === known) return true;
  if (!/^[a-z]+$/.test(said) || !/^[a-z]+$/.test(known) || said.length < 5) return false;
  return distance(said, known) <= (said.length >= 8 ? 2 : 1);
}

function ordinalOf(query: string[]): number | null {
  const core = query.filter(word => !ORDINAL_FRAME.has(word));
  if (core.length !== 1 || query.length - core.length > 2) return null;
  const word = core[0];
  if (/^\d{1,2}$/.test(word)) return Number(word);
  return ORDINAL_WORDS.get(word) ?? null;
}

function byOrdinal(query: string[], options: OptionSpec[]): OptionMatch {
  const position = ordinalOf(query);
  if (position === null || position < 1 || position > MAX_ORDINAL) return NONE;
  const chosen = options[position - 1];
  return chosen && chosen.ordinal !== false ? { kind: 'match', id: chosen.id } : NONE;
}

function byLabel(query: string[], options: OptionSpec[]): OptionMatch {
  const said = query.join(' ');
  const hits = options.filter(option =>
    option.labels.some(label => wordsOf(label).join(' ') === said),
  );
  return hits.length === 1 ? { kind: 'match', id: hits[0].id } : NONE;
}

function byWords(query: string[], options: OptionSpec[]): OptionMatch {
  const content = query.filter(word => !FILLER.has(word));
  if (content.length > MAX_CONTENT_WORDS) return NONE;
  if (content.length === 0) {
    return options.length > 1 ? { kind: 'ambiguous', ids: options.map(option => option.id) } : NONE;
  }
  const covering = options.filter(option => {
    const known = option.labels.flatMap(wordsOf);
    return content.every(word => known.some(item => sameWord(word, item)));
  });
  if (covering.length === 1) return { kind: 'match', id: covering[0].id };
  if (covering.length > 1) return { kind: 'ambiguous', ids: covering.map(option => option.id) };
  return NONE;
}

export function matchOption(raw: string, options: OptionSpec[]): OptionMatch {
  const query = wordsOf(raw);
  if (query.length === 0 || options.length === 0) return NONE;
  for (const strategy of [byOrdinal, byLabel, byWords]) {
    const found = strategy(query, options);
    if (found.kind !== 'none') return found;
  }
  return NONE;
}
