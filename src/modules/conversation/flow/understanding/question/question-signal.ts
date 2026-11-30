import { wordsOf } from '../options/option-match';
import { isCapabilitiesQuestion } from './capabilities';
import { isQuestionInvite, keyWords } from './question-invite';

export type QuestionSignal = 'strong' | 'weak' | 'none';

const QUESTION_STARTS = new Set([
  'quais',
  'qual',
  'como',
  'quanto',
  'quando',
  'onde',
  'voces',
  'vcs',
  'posso',
]);
const QUESTION_NOUNS = /\b(?:duvidas?|perguntas?)\b/;
const PAUSE =
  /^(?:(?:esquece|esqueca) )?(?:vamos voltar|voltar|volta|pera|pera ai|perai|espera|calma|pausa)$/;

export function questionSignal(text: string): QuestionSignal {
  if (isQuestionInvite(text) || isCapabilitiesQuestion(text)) return 'strong';
  const [first] = wordsOf(text);
  if (text.trim().endsWith('?') || (first && QUESTION_STARTS.has(first))) return 'weak';
  return QUESTION_NOUNS.test(keyWords(text)) ? 'weak' : 'none';
}

export function isPausePhrase(text: string): boolean {
  return PAUSE.test(wordsOf(text).join(' '));
}
