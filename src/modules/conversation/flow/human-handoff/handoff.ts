import type {
  HandoffOrderSummary,
  HandoffOutcome,
  HandoffReason,
} from 'src/modules/handoff/contracts/handoff.types';
import { isLeavableReason } from 'src/modules/handoff/contracts/queue-exit';
import type { Reply, ReplyOption } from '../../contracts/conversation.types';
import type { FlowTools, OrderState, Step, StepResult } from '../flow.types';
import { paymentLine } from '../messages/message-format';
import { msg } from '../messages/messages';
import { buttons, text } from '../messages/replies';
import { wordsOf } from '../understanding/options/option-match';

export const HANDOFF_CHOICE = 'handoff:request';
export const CANCELLATION_CHOICE = 'handoff:cancellation';
export const QUEUE_LEAVE_CHOICE = 'queue:leave';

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

export const STEP_LABELS: Record<Step, string> = {
  askName: 'Nome do cliente',
  askCpf: 'CPF do cliente',
  askCpfPrefix: 'Confirmação de identidade',
  confirmCpf: 'Confirmação de identidade',
  offerRepeat: 'Oferta de repetir o último pedido',
  chooseAddress: 'Escolha do endereço',
  askNewAddress: 'Novo endereço',
  askAddressField: 'Dados do endereço',
  confirmAddress: 'Confirmação do endereço',
  chooseProduct: 'Escolha do produto',
  searchProduct: 'Busca de produto',
  pickProduct: 'Escolha entre produtos parecidos',
  chooseQuantity: 'Escolha da quantidade',
  askQuantity: 'Quantidade',
  choosePayment: 'Forma de pagamento',
  askNeedsChange: 'Precisa de troco',
  askChangeAmount: 'Valor do troco',
  summary: 'Resumo do pedido',
  chooseCorrection: 'Correção do pedido',
  creatingSale: 'Criando a venda',
  saleFailed: 'Falha ao criar a venda',
};

export const ORDER_START_CHOICE = 'order:start';

export function orderStartButton(): ReplyOption {
  return { id: ORDER_START_CHOICE, title: msg.orderStart };
}

export function resumeOrderButton(): ReplyOption {
  return { id: ORDER_START_CHOICE, title: msg.resumeOrder };
}

export function handoffButton(): ReplyOption {
  return { id: HANDOFF_CHOICE, title: msg.talkToAgent };
}

export function cancellationButton(): ReplyOption {
  return { id: CANCELLATION_CHOICE, title: msg.talkToAgent };
}

export function leaveQueueButton(): ReplyOption {
  return { id: QUEUE_LEAVE_CHOICE, title: msg.leaveQueue };
}

export function queueNotice(body: string): Reply {
  return buttons(`${body} ${msg.queueExitHint}`, [leaveQueueButton()]);
}

export function offer(body: string): Reply {
  return buttons(body, [handoffButton()]);
}

export function handoffSummary(state: OrderState | null): HandoffOrderSummary | null {
  if (!state) return null;
  const stepLabel = STEP_LABELS[state.step];
  if (state.step === 'askCpfPrefix' || state.step === 'confirmCpf') {
    return { stepLabel, identityConfirmed: false, newCustomer: false };
  }
  const { customer, product, quantity, requestedQuantity, address, payment, quote } = state;
  return {
    stepLabel,
    identityConfirmed: true,
    newCustomer: customer.id === undefined,
    customerName: customer.name,
    product: product?.name,
    quantity: quantity ?? requestedQuantity,
    address: address ? msg.addressFull(address) : undefined,
    payment: payment ? paymentLine(state) : undefined,
    total: quote?.total,
  };
}

export function requestReasonFor(state: OrderState | null): HandoffReason {
  return state?.step === 'saleFailed' ? 'sale_failed' : 'customer_request';
}

function queueReply(outcome: HandoffOutcome, reason: HandoffReason): Reply {
  const body =
    outcome.status === 'queued'
      ? outcome.open
        ? msg.handoffQueued
        : msg.handoffClosed(outcome.nextOpening)
      : msg.handoffAlreadyQueued;
  return isLeavableReason(reason) ? queueNotice(body) : text(body);
}

export function handoffReply(
  outcome: HandoffOutcome,
  tools: FlowTools,
  reason: HandoffReason,
): Reply {
  if (outcome.status === 'unavailable') return text(msg.talkToStore(tools.storePhone));
  return queueReply(outcome, reason);
}

export async function handoff(
  state: OrderState | null,
  phone: string,
  reason: HandoffReason,
  tools: FlowTools,
): Promise<StepResult> {
  const outcome = await tools.requestHandoff({ phone, reason, summary: handoffSummary(state) });
  return { state, replies: [handoffReply(outcome, tools, reason)] };
}

export async function identityHandoff(
  state: OrderState | null,
  phone: string,
  tools: FlowTools,
  keep: {
    state: OrderState | null;
    summary: HandoffOrderSummary | null;
    requested?: boolean;
  } = {
    state: null,
    summary: handoffSummary(state),
  },
): Promise<StepResult> {
  const outcome = await tools.requestHandoff({
    phone,
    reason: 'identity_failure',
    summary: keep.summary,
  });
  if (outcome.status === 'unavailable') {
    return { state: keep.state, replies: [text(msg.identityContactStore(tools.storePhone))] };
  }
  const queued = queueReply(outcome, 'identity_failure');
  const replies = keep.requested ? [queued] : [text(msg.identityHandoff), queued];
  return { state: keep.state, replies };
}
