import { Injectable } from '@nestjs/common';
import { env } from '../../config/env';
import type { ViacepAddress } from '../../integrations/viacep/viacep.client';
import { AddressGateway } from './address.gateway';
import type { AddressDraft } from './contracts/address.types';

const UF_PATTERN = /^[A-Z]{2}$/;

function draftOf(found: ViacepAddress): AddressDraft {
  return {
    postalCode: found.postalCode,
    street: found.street,
    neighborhood: found.neighborhood,
    city: found.city,
    state: found.state,
  };
}

@Injectable()
export class AddressService {
  constructor(private readonly gateway: AddressGateway) {}

  async fromCep(cep: string): Promise<AddressDraft | null> {
    const found = await this.gateway.lookupCep(cep);
    return found ? draftOf(found) : null;
  }

  async fromText(text: string): Promise<AddressDraft | null> {
    const draft = await this.gateway.parseText(text);
    if (!draft) {
      return null;
    }
    if (draft.postalCode) {
      const digits = draft.postalCode.replace(/\D/g, '');
      if (digits) {
        draft.postalCode = digits;
      } else {
        delete draft.postalCode;
      }
    }
    const completed = await this.completeFromCep(draft);
    const uf = completed.state?.trim().toUpperCase();
    return {
      ...completed,
      city: completed.city ?? env.STORE_CITY,
      state: uf && UF_PATTERN.test(uf) ? uf : env.STORE_STATE,
    };
  }

  private async completeFromCep(draft: AddressDraft): Promise<AddressDraft> {
    if (!draft.postalCode) {
      return draft;
    }
    const found = await this.gateway.findCep(draft.postalCode);
    return found ? { ...draftOf(found), ...draft } : draft;
  }
}
