import { wordsOf } from '../understanding/options/option-match';

const LEAVE_QUEUE_PHRASES = new Set([
  'voltar',
  'voltar ao pedido',
  'sair da fila',
  'cancelar atendimento',
  'quero pedir',
]);

const AGENT_NOUN = '(?:atendente|atendimento humano|humano)';
const AGENT_REQUESTS = [
  new RegExp(
    `\\b(?:falar|conversar|fala|papo|atendimento) com (?:um |uma |o |a )?(?:${AGENT_NOUN}|alguem)\\b`,
  ),
  new RegExp(
    `\\b(?:passa|passe|passar|transfere|transfira|transferir|chama|chame|chamar|encaminha|encaminhe|encaminhar|coloca|coloque|colocar|ponha|manda|mande|mandar) (?:me |eu |pra |para |com |a |o |um |uma )*${AGENT_NOUN}\\b`,
  ),
  new RegExp(
    `\\b(?:quero|queria|preciso|precisava|gostaria|posso|pode|poderia|tem|da pra|tem como) (?:de |ter |um |uma |o |a )*${AGENT_NOUN}\\b`,
  ),
];
const AGENT_ONLY = new Set([
  'atendente',
  'humano',
  'atendimento',
  'um',
  'uma',
  'por',
  'favor',
  'pfv',
  'pf',
  'ai',
  'agora',
  'humana',
]);
const AGENT_REFUSED = /\b(?:nao|nunca|sem) (?:quero|preciso|precisa|vou querer|quero mais)\b/;

export function asksForAgent(raw: string): boolean {
  const said = wordsOf(raw).join(' ');
  if (said === '' || AGENT_REFUSED.test(said)) return false;
  const words = said.split(' ');
  if (words.includes('atendente') || words.includes('humano') || words.includes('atendimento')) {
    if (words.every(word => AGENT_ONLY.has(word))) return true;
  }
  return AGENT_REQUESTS.some(pattern => pattern.test(said));
}

export function asksToLeaveQueue(raw: string): boolean {
  return LEAVE_QUEUE_PHRASES.has(wordsOf(raw).join(' '));
}
