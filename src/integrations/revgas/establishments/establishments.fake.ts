import { type Page, paginate } from '../shared/pagination';
import { FailingFake } from '../testing/failure-queue';
import type { EstablishmentsApi } from './establishments.api';
import { FAKE_ESTABLISHMENT } from './establishments.fixtures';
import type { RevgasEstablishment } from './establishments.schemas';

export class EstablishmentsFake extends FailingFake implements EstablishmentsApi {
  async list(): Promise<Page<RevgasEstablishment>> {
    if (this.failures.trip('read', 'list')) return paginate([]);
    return paginate([FAKE_ESTABLISHMENT]);
  }
}
