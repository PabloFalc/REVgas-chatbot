import { addressMessages } from './messages-address';
import { conversationMessages } from './messages-conversation';
import { customerMessages } from './messages-customer';
import { orderMessages } from './messages-order';
import { saleMessages } from './messages-sale';

export const msg = {
  ...customerMessages,
  ...addressMessages,
  ...orderMessages,
  ...saleMessages,
  ...conversationMessages,
};
