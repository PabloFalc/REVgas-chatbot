import { asks as addressAsks, handlers as addressHandlers } from './address/address.step';
import {
  asks as customerAsks,
  handlers as customerHandlers,
  start as customerStart,
} from './customer/customer.step';
import { asks as paymentAsks, handlers as paymentHandlers } from './payment.step';
import { asks as productAsks, handlers as productHandlers } from './product/product.step';
import { asks as quantityAsks, handlers as quantityHandlers } from './product/quantity.step';
import { asks, handlers } from './registry';
import { asks as repeatAsks, handlers as repeatHandlers } from './repeat.step';
import { asks as summaryAsks, handlers as summaryHandlers } from './summary/summary.step';

Object.assign(
  asks,
  customerAsks,
  addressAsks,
  productAsks,
  quantityAsks,
  paymentAsks,
  summaryAsks,
  repeatAsks,
);
Object.assign(
  handlers,
  customerHandlers,
  addressHandlers,
  productHandlers,
  quantityHandlers,
  paymentHandlers,
  summaryHandlers,
  repeatHandlers,
);

export const start = customerStart;

export { asks, handlers };
