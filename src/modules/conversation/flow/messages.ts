import type { Address } from 'src/modules/address/contracts/address.types';
import type { BasePrice, Product } from 'src/modules/catalog/contracts/catalog.types';
import type { OrderStatus } from 'src/modules/order/contracts/order.types';
import { formatMoney } from 'src/utils/money';
import { parseBrasiliaTimestamp } from 'src/utils/parse-brasilia-timestamp';
import type { Opening, ServiceWindow } from 'src/utils/service-hours';
import { firstName } from 'src/utils/text';
import { MAX_QUANTITY, type OrderState, type RepeatOffer, type Step } from './flow.types';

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

function storeContact(phone?: string): string {
  return phone ? `Fale com a revenda: ${phone}.` : 'Fale direto com a revenda.';
}

function addressLabel(address: Address): string {
  return `${address.street}, ${address.number} – ${address.neighborhood}`;
}

function addressFull(address: Address): string {
  return `${addressLabel(address)}, ${address.city}/${address.state}`;
}

export function paymentLine(state: OrderState): string {
  const label = state.payment?.label ?? '';
  if (state.payment?.type === 'MONEY' && state.changeFor) {
    return `${label} (troco para ${formatMoney(state.changeFor)})`;
  }
  return label;
}

const WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

function openingWhen(opening: Opening): string {
  const [hours, minutes] = opening.time.split(':');
  const time = `${Number(hours)}h${minutes === '00' ? '' : minutes}`;
  if (opening.inDays === 0) return `hoje às ${time}`;
  if (opening.inDays === 1) return `amanhã às ${time}`;
  return `${WEEKDAYS[opening.weekday]} às ${time}`;
}

const SHORT_DAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

function joinList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} e ${items.at(-1)}`;
}

function clock(minutes: number): string {
  const hours = String(Math.floor(minutes / 60)).padStart(2, '0');
  return `${hours}:${String(minutes % 60).padStart(2, '0')}`;
}

function dayHours(windows: ServiceWindow[], day: number): string {
  return joinList(
    windows
      .filter(window => window.day === day)
      .sort((a, b) => a.start - b.start)
      .map(window => `${clock(window.start)} às ${clock(window.end)}`),
  );
}

function dayRange(days: number[]): string {
  const names = days.map(day => SHORT_DAYS[day]);
  if (names.length <= 2) return joinList(names);
  return `${names[0]} a ${names.at(-1)}`;
}

function formatWindows(windows: ServiceWindow[]): string {
  const groups: { days: number[]; hours: string }[] = [];
  let previous: number | null = null;
  for (const day of WEEK_ORDER) {
    const hours = dayHours(windows, day);
    if (!hours) {
      previous = null;
      continue;
    }
    const last = groups.at(-1);
    if (last && previous !== null && last.hours === hours) last.days.push(day);
    else groups.push({ days: [day], hours });
    previous = day;
  }
  return groups.map(group => `${dayRange(group.days)}, ${group.hours}`).join('; ');
}

function priceLine({ product, minPrice, varies }: BasePrice): string {
  const price = formatMoney(minPrice);
  return `- ${product.name}: ${varies ? `a partir de ${price}` : price}`;
}

const ORDER_STATUS_LABELS = new Map([
  ['OPEN', 'recebido'],
  ['ACTIVE', 'em andamento'],
  ['CONFIRM', 'confirmado'],
  ['CHECK', 'em conferência'],
  ['WARNING', 'com pendência, um atendente vai verificar'],
]);

const DELIVERY_DATE = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  day: '2-digit',
  month: '2-digit',
});
const DELIVERY_TIME = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  hour: '2-digit',
  minute: '2-digit',
});

function orderStatus(sale: OrderStatus): string {
  const label = ORDER_STATUS_LABELS.get(sale.status) ?? 'em andamento';
  const lines = [`Pedido nº ${sale.saleId}: ${label}.`];
  if (sale.delivererName) lines.push(`Entregador: ${sale.delivererName}.`);
  const delivered = parseBrasiliaTimestamp(sale.deliveredAt);
  if (!Number.isNaN(delivered)) {
    lines.push(
      `Entrega registrada em: ${DELIVERY_DATE.format(delivered)} às ${DELIVERY_TIME.format(delivered)}.`,
    );
  }
  return lines.join('\n');
}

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

export const msg = {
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
  chooseAddress: 'Para onde vai o gás?',
  viewAddresses: 'Ver endereços',
  otherAddress: 'Outro endereço',
  addressOption: (n: number) => `Endereço ${n}`,
  askNewAddress: 'Qual o endereço de entrega? Mande o CEP ou o endereço completo.',
  cepNotFound: 'Não achei esse CEP. Pode mandar de novo ou me passar o endereço completo?',
  cepLookupUnavailable:
    'Não consegui consultar o CEP agora. Me manda o endereço por extenso, com rua, número e bairro?',
  askStreet: 'Qual é a rua?',
  askNumber: 'Qual é o número? Se não tiver, mande S/N.',
  askNumberAfterUnit: (unit: string) =>
    `Anotei "${unit}" como complemento. Qual é o número do prédio na rua? Se não tiver, mande S/N.`,
  askNeighborhood: 'Qual é o bairro?',
  didNotUnderstandAddress: 'Não consegui entender. Me manda o CEP?',
  confirmAddress: (address: Address) => `É esse o endereço?\n${addressFull(address)}`,
  addressOk: 'Está certo',
  addressRetype: 'Corrigir',
  chooseProduct: 'Qual gás você quer?',
  viewProducts: 'Ver produtos',
  searchByName: 'Buscar pelo nome',
  askProductSearch: 'Digite parte do nome do produto que você procura.',
  noProductsAvailable:
    'Não temos produto disponível para pedido agora. Se preferir, fale com um atendente.',
  productNotFound: 'Não encontrei nenhum produto com esse nome. Tente outro nome.',
  chooseQuantity: (product: Product) => `Quantos ${product.name} você quer?`,
  otherQuantity: 'Outra',
  askQuantity: 'Mande a quantidade (um número inteiro, 1 ou mais).',
  invalidQuantity: 'Não entendi a quantidade. Mande um número inteiro, 1 ou mais.',
  stockLimit: (stock: number, product: string) =>
    `Temos só ${stock} ${stock === 1 ? 'unidade' : 'unidades'} de ${product} agora.`,
  quantityAboveMax: `Pedidos acima de ${MAX_QUANTITY} unidades são atendidos por um atendente.`,
  choosePayment: 'O pagamento é feito na entrega. Como você prefere pagar?',
  viewPayments: 'Ver formas',
  noPaymentOption:
    'Não encontrei uma forma de pagamento disponível para este pedido. Você pode revisar ou falar com um atendente.',
  noPriceForPayment: 'Não temos preço para essa forma de pagamento. Escolha outra.',
  askNeedsChange: (total: number) => `Total: ${formatMoney(total)}. Vai precisar de troco?`,
  noChangeNeeded: 'Não preciso',
  needsChange: 'Sim',
  askChangeAmount: 'Troco para quanto?',
  invalidChange: (total: number) =>
    `Troco para quanto? Manda um valor só, de no mínimo ${formatMoney(total)}.`,
  summary: (state: OrderState) =>
    [
      'Confira seu pedido:',
      `${state.quantity}× ${state.product?.name ?? ''}`,
      state.address ? addressLabel(state.address) : '',
      paymentLine(state),
      `Total: ${formatMoney(state.quote?.total ?? 0)}`,
      'O pagamento é feito na entrega.',
    ].join('\n'),
  confirm: 'Confirmar',
  fix: 'Corrigir',
  cancelOrder: 'Cancelar pedido',
  staleConfirmation: 'O pedido mudou desde esse botão. Confira o resumo atualizado para confirmar.',
  summaryUpdated: 'Atualizei o pedido. Confira o novo resumo antes de confirmar.',
  chooseCorrection: 'O que você quer corrigir?',
  fixProduct: 'Produto',
  fixAddress: 'Endereço',
  fixPayment: 'Pagamento',
  saleCreated: (id: number, total: number) =>
    `Pedido nº ${id} registrado na revenda. Total: ${formatMoney(total)}.`,
  saleClosing: 'O pagamento é feito na entrega. Se precisar de algo, é só chamar.',
  demoSaleCreated: (id: number, total: number) =>
    `Pedido de demonstração nº ${id}. Total: ${formatMoney(total)}.`,
  saleFailed:
    'Não consegui registrar seu pedido agora. Nada foi cobrado. Quer tentar de novo ou falar com um atendente?',
  saleRejected: 'Não foi possível registrar seu pedido.',
  saleStoreUnavailable:
    'Estou com instabilidade para registrar pedidos agora. Seu pedido não foi enviado. Tente confirmar de novo em alguns minutos.',
  saleUncertain:
    'Não consegui confirmar se seu pedido foi registrado. Para não duplicar, não vou enviar de novo. Chamei um atendente para conferir com a revenda.',
  saleUncertainNoAgent:
    'Não consegui confirmar se seu pedido foi registrado. Para não duplicar, não refaça o pedido por aqui.',
  priceChanged: 'O preço mudou desde o resumo. Confira os valores atualizados antes de confirmar.',
  retry: 'Tentar de novo',
  saleInProgress: 'Estou registrando seu pedido, só um instante.',
  cancelled: 'Pedido cancelado. É só mandar mensagem quando quiser pedir.',
  draftDiscarded:
    'Pronto, descartei este pedido. Nada foi enviado à revenda. É só mandar mensagem quando quiser pedir.',
  cancelNeedsAgent:
    'Não tenho pedido em andamento aqui. Se você quer cancelar um pedido já feito, um atendente resolve isso.',
  cancellationForwarded:
    'Vou encaminhar seu pedido de cancelamento para um atendente. Não cancelei a venda automaticamente.',
  talkToStore: (phone?: string) => storeContact(phone),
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
  notCarried: (item: string | null) => (item ? `Não temos ${item}.` : 'Não temos esse produto.'),
  notSold: (item: string | null, products: string[]) => {
    const missing = msg.notCarried(item);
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
