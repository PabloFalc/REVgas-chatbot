import { wordsOf } from '../options/option-match';

const GREETING = '(?:(?:oi|ola|bom dia|boa tarde|boa noite) )?';
const INTERJECTION = '(?:(?:mano|cara|meu deus|moco|moca|por favor) )?';
const SUBJECT = '(?:eu )?';
const DET = '(?:uma |umas |algumas |minha |minhas )?';
const NOUN = '(?:duvidas?|perguntas?)';
const YOU = '(?:voce|vc|vcs|voces)';

const INVITES = [
  `(?:tenho|to com|tou com|estou com) ${DET}${NOUN}`,
  `posso (?:te )?(?:perguntar|(?:fazer|tirar) ${DET}${NOUN})(?: uma coisa| algo)?`,
  `(?:quero|queria|gostaria de) (?:tirar|fazer) ${DET}${NOUN}`,
  `(?:quero|queria|gostaria) que ${YOU} (?:tire|tirasse|responda|respondesse) ${DET}${NOUN}(?: minhas?| comigo| pra mim)?`,
  `(?:me )?(?:tira|tire|tirar) ${DET}${NOUN}(?: minhas?| pra mim)?`,
].map(body => new RegExp(`^${GREETING}${INTERJECTION}${SUBJECT}${body}$`));

const KEY_WORDS = [
  'duvida',
  'duvidas',
  'pergunta',
  'perguntas',
  'perguntar',
  'tira',
  'tire',
  'tirar',
  'quais',
  'voce',
  'voces',
  'pra',
  'mim',
];
const MIN_TYPO_LENGTH = 4;

function withinOneEdit(word: string, target: string): boolean {
  if (Math.abs(word.length - target.length) > 1) return false;
  const rows = word.length + 1;
  const cols = target.length + 1;
  const cost: number[][] = Array.from({ length: rows }, (_, i) =>
    Array.from({ length: cols }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const swap = word[i - 1] === target[j - 1] ? 0 : 1;
      cost[i][j] = Math.min(cost[i - 1][j] + 1, cost[i][j - 1] + 1, cost[i - 1][j - 1] + swap);
      if (i > 1 && j > 1 && word[i - 1] === target[j - 2] && word[i - 2] === target[j - 1]) {
        cost[i][j] = Math.min(cost[i][j], cost[i - 2][j - 2] + 1);
      }
    }
  }
  return cost[word.length][target.length] <= 1;
}

function keyWord(word: string): string {
  if (word.length < MIN_TYPO_LENGTH || KEY_WORDS.includes(word)) return word;
  return KEY_WORDS.find(key => withinOneEdit(word, key)) ?? word;
}

export function keyWords(text: string): string {
  return wordsOf(text).map(keyWord).join(' ');
}

export function isQuestionInvite(text: string): boolean {
  const normalized = keyWords(text);
  return normalized !== '' && INVITES.some(pattern => pattern.test(normalized));
}
