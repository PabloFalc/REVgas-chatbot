import { clone } from '../shared/fake';
import { FailingFake } from '../testing/failure-queue';
import type { PaymentTypesApi } from './payment-types.api';
import { FAKE_PAYMENT_TYPES } from './payment-types.fixtures';
import type { RevgasPaymentType } from './payment-types.schemas';

export class PaymentTypesFake extends FailingFake implements PaymentTypesApi {
  async list(): Promise<RevgasPaymentType[]> {
    if (this.failures.trip('read', 'list')) return [];
    return clone(FAKE_PAYMENT_TYPES);
  }
}
