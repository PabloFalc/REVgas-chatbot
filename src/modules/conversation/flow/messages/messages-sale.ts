import { formatMoney } from 'src/utils/money';
import { type OrderState } from '../flow.types';
import { addressLabel, paymentLine, storeContact } from './message-format';

export const saleMessages = {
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
};
