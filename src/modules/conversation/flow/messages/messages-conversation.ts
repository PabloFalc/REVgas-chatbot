import type { BasePrice } from 'src/modules/catalog/contracts/catalog.types';
import type { Opening, ServiceWindow } from 'src/utils/time/service-hours';
import { type Step } from '../flow.types';
import {
  addressFull,
  addressLabel,
  formatWindows,
  joinList,
  openingWhen,
  priceLine,
} from './message-format';

const YES_NO_STEPS: Step[] = ['confirmCpf', 'confirmAddress', 'askNeedsChange'];
const CHOICE_STEPS: Step[] = [
  'offerRepeat',
  'chooseAddress',
  'chooseProduct',
  'pickProduct',
  'chooseQuantity',
  'choosePayment',
  'summary',
  'chooseCorrection',
];

const notCarried = (item: string | null) =>
  item ? `Não temos ${item}.` : 'Não temos esse produto.';

export const conversationMessages = {
  talkToAgent: 'Falar com atendente',
  orderStart: 'Fazer pedido',
  wantToOrder: 'Quer fazer um pedido?',
  wantAgentOrOrder: 'Quer falar com um atendente ou fazer um pedido?',
  resumeOrder: 'Continuar pedido',
  pauseOrder: 'Tudo bem, seu pedido fica guardado. Pode perguntar o que quiser.',
  askIfQuestion: 'Não entendi se isso é uma dúvida ou parte do endereço. Qual dos dois?',
  isQuestion: 'É uma dúvida',
  isAddress: 'É meu endereço',
  afterLongAnswer: 'Quando quiser, é só continuar o pedido.',
  questionNudge: 'Parece que sua dúvida foi resolvida. Vamos continuar seu pedido?',
  emergency:
    'Se você sente cheiro de gás ou suspeita de vazamento: feche o registro do botijão, não acenda fogo nem mexa em interruptores ou tomadas, abra portas e janelas, saia do local e ligue para os Bombeiros no 193.',
  handoffQueued:
    'Você está na fila de atendimento. Assim que um atendente estiver disponível, ele falará com você.',
  handoffAlreadyQueued: 'Seu atendimento já está na fila. Aguarde por aqui.',
  handoffClosed: (opening: Opening | null) =>
    opening
      ? `Estamos fechados agora. Abrimos ${openingWhen(opening)}. Sua conversa ficou na fila e um atendente responde quando abrirmos, sem precisar mandar nova mensagem.`
      : 'Estamos fechados agora. Sua conversa ficou na fila e um atendente responde quando abrirmos, sem precisar mandar nova mensagem.',
  leaveQueue: 'Voltar ao pedido',
  queueExitHint: 'Se preferir fazer seu pedido por aqui, é só tocar no botão.',
  leftQueue: 'Tudo certo, você saiu da fila de atendimento.',
  noDiscount: 'O preço é o da tabela da revenda.',
  offTopicRefusal:
    'Sou o assistente da revenda: posso te ajudar com pedidos e dúvidas sobre gás e entrega.',
  offense: 'Vamos manter a conversa respeitosa. Posso te ajudar com seu pedido de gás.',
  notKnown: 'Não tenho essa informação. Quer falar com um atendente?',
  questionInvite:
    'Claro! Pode perguntar. Consigo te ajudar com horário, entrega, formas de pagamento, vale-gás, troca de botijão e segurança.',
  capabilities: (topics: string[]) =>
    ['Posso tirar dúvidas sobre:', ...topics.map(topic => `- ${topic}`), 'É só perguntar.'].join(
      '\n',
    ),
  offerAgent: 'Se quiser falar com um atendente, é só tocar no botão.',
  deliveryFee:
    'Não tenho o valor da entrega por aqui. O resumo do pedido mostra o total antes de você confirmar. Quer falar com um atendente?',
  stuck: 'Não estou conseguindo entender. Quer falar com um atendente?',
  noServiceHours:
    'Não tenho o horário de atendimento cadastrado aqui. Quer falar com um atendente?',
  noPrice: 'Não consegui consultar os preços agora. Quer falar com um atendente?',
  serviceHours: (windows: ServiceWindow[], open: boolean) =>
    `Nosso horário de atendimento: ${formatWindows(windows)}.\n${open ? 'Estamos abertos agora.' : 'Estamos fechados agora.'}`,
  paymentsAccepted: (labels: string[]) => `Aceitamos: ${joinList(labels)}.`,
  prices: (list: BasePrice[]) =>
    ['Preços de hoje:', ...list.map(priceLine), 'O total aparece no resumo do pedido.'].join('\n'),
  notCarried,
  notSold: (item: string | null, products: string[]) => {
    const missing = notCarried(item);
    return products.length > 0 ? `${missing} Temos: ${joinList(products)}.` : missing;
  },
  notUnderstood: 'Não entendi.',
  chooseAmbiguousProduct: 'Qual desses você quer?',
  noted: (parts: string[]) => `Anotado: ${parts.join(', ')}.`,
  textOnly:
    'Por enquanto só entendo texto e os botões. Se preferir, toque no botão para falar com um atendente.',
  unavailable: 'Estou com instabilidade agora, tenta de novo em instantes.',
  reminder: 'Ainda está aí? Seu pedido fica guardado por mais 5 minutos.',
  addressLabel,
  addressFull,
  farewell: 'Por nada! Quando precisar de gás, é só chamar por aqui.',
  orderExpired: 'Esse pedido não está mais aberto. Vamos começar um novo.',
  saleAck: 'Combinado! Quando precisar de gás, é só chamar por aqui.',
  thanksResume: 'Por nada! Seu pedido continua aberto, vamos seguir de onde paramos.',
  giveUpIdle: 'Tudo bem. Quando quiser pedir, é só mandar mensagem.',
  handoffQueuedAgain:
    'Continuo por aqui. Você segue na fila e o atendente já foi avisado, é só aguardar.',
  notUnderstoodAt: (step: Step) => {
    if (YES_NO_STEPS.includes(step)) {
      return 'Não consegui entender se é sim ou não. Toque em um dos botões ou escreva "sim" ou "não".';
    }
    if (CHOICE_STEPS.includes(step)) {
      return 'Não consegui entender qual opção você quer. Toque em uma delas ou escreva o nome ou o número.';
    }
    return 'Não consegui entender. Pode escrever de outro jeito?';
  },
  ambiguousChoice:
    'Tem mais de uma opção parecida com isso. Toque em uma delas ou escreva o nome completo.',
  busy: 'Ainda estou cuidando da sua mensagem anterior. Manda essa de novo em instantes.',
};
