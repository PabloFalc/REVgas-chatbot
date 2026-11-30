import type { SaleOrder } from 'src/modules/order/contracts/order.types';
import { formatMoney } from 'src/utils/money';
import type { FlowTools, OrderState } from '../../flow.types';
import { msg } from '../../messages/messages';
import { text } from '../../messages/replies';

export function buildOrder(state: OrderState): SaleOrder | null {
  const { customer, address, product, quantity, payment, quote } = state;
  if (customer.id === undefined || !address || !product || !quantity || !payment || !quote) {
    return null;
  }
  return {
    customerId: customer.id,
    address,
    productId: product.id,
    productName: product.name,
    quantity,
    unitPrice: quote.unitPrice,
    paymentType: payment.type,
    total: quote.total,
    ...(typeof state.changeFor === 'number'
      ? { observation: `Troco para ${formatMoney(state.changeFor)}` }
      : {}),
  };
}

export function saleCreated(id: number, total: number, tools: FlowTools) {
  const created = tools.demo ? msg.demoSaleCreated(id, total) : msg.saleCreated(id, total);
  const closing = tools.mvpNotice || tools.demo ? msg.mvpNotice(tools.demo) : msg.saleClosing;
  return text(`${created}\n${closing}`);
}
