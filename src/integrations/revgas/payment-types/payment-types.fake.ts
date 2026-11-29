import { clone } from '../shared/fake';
import type { PaymentTypesApi } from './payment-types.api';
import { FAKE_PAYMENT_TYPES } from './payment-types.fixtures';
import type { RevgasPaymentType } from './payment-types.schemas';

export class PaymentTypesFake implements PaymentTypesApi {
  async list(): Promise<RevgasPaymentType[]> {
    return clone(FAKE_PAYMENT_TYPES);
  }
}
