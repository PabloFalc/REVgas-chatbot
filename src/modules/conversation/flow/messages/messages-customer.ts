import type { OrderStatus } from 'src/modules/order/contracts/order.types';
import { formatMoney } from 'src/utils/money';
import { firstName } from 'src/utils/text';
import { type RepeatOffer } from '../flow.types';
import { addressLabel, orderStatus, storeContact } from './message-format';

const SIMULATED_MVP_NOTICE =
  'Este é um ambiente de demonstração do MVP da RevGás. O pedido é só um teste: nada é registrado, entregue ou cobrado.';
const LIVE_MVP_NOTICE =
  'Este é um ambiente de testes do MVP da RevGás. O pedido fica registrado no sistema da RevGás para validação, mas nenhuma entrega será feita e nada será cobrado.';

function mvpNotice(simulated: boolean): string {
  return simulated ? SIMULATED_MVP_NOTICE : LIVE_MVP_NOTICE;
}

function withMvpNotice(greeting: string, simulated: boolean): string {
  const [first, ...rest] = greeting.split('\n');
  return [first, mvpNotice(simulated), ...rest].join('\n');
}

export const customerMessages = {
  orderStatus,
  demoOrderStatus: (sale: OrderStatus) => `Pedido de demonstração.\n${orderStatus(sale)}`,
  mvpNotice,
  greetingWithNotice: withMvpNotice,
  noOrderForPhone: 'Não encontrei pedido para este número.',
  noRecentOrderForPhone: 'Não encontrei pedido recente para este número.',
  welcomeNew:
    'Olá! Ainda não temos seu cadastro, então preciso de alguns dados para fazer seu pedido.\nQual é o seu nome completo?',
  welcomeBack: (name: string) => {
    const first = firstName(name);
    return `Olá${first ? `, ${first}` : ''}! Que bom te ver por aqui. Vamos fazer seu pedido?`;
  },
  offerRepeat: (offer: RepeatOffer) =>
    `Quer repetir seu último pedido?\n${offer.quantity}× ${offer.product.name} · ${offer.payment.label} · Total ${formatMoney(offer.quote.total)}\n${addressLabel(offer.address)}`,
  repeatOrder: 'Repetir',
  newOrder: 'Novo pedido',
  askName: 'Qual é o seu nome completo?',
  invalidName: 'Pode me passar nome e sobrenome? Preciso do nome completo.',
  askCpf: 'Obrigado! Agora me passa seu CPF, só os números.',
  invalidCpf: 'Esse CPF não parece válido. Pode conferir e mandar de novo?',
  askFullCpf: 'Para sua segurança, me passa seu CPF completo.',
  cpfMismatch: 'Não consegui confirmar. Pode conferir o CPF e digitar de novo?',
  identityHandoff: 'Não consegui confirmar seus dados por aqui. Vou passar para um atendente.',
  ownerChanged: 'Número mudou de dono',
  identityContactStore: (phone?: string) =>
    `Não consegui confirmar seus dados por aqui. ${storeContact(phone)}`,
  registerFailed:
    'Não consegui concluir seu cadastro. Você pode corrigir seus dados ou falar com um atendente.',
  fixData: 'Corrigir dados',
};
