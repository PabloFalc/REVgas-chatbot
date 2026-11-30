import type { Product } from 'src/modules/catalog/contracts/catalog.types';
import { formatMoney } from 'src/utils/money';
import { MAX_QUANTITY } from '../flow.types';

export const orderMessages = {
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
};
