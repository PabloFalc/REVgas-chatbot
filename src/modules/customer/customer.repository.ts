import { Inject, Injectable } from '@nestjs/common';
import {
  RevgasDuplicateError,
  RevgasValidationError,
} from '../../core/errors/revgas/revgas.errors';
import { REVGAS_CLIENT, type RevgasClient } from '../../integrations/revgas/revgas.client';
import type { Address } from '../address/contracts/address.types';
import {
  CpfTakenError,
  type Customer,
  type CustomerCandidate,
  type CustomerHistory,
  CustomerRejectedError,
  type NewCustomer,
} from './contracts/customer.types';
import { addressKey, toAddress, toCandidate, toCustomer, toLastOrder } from './customer.mappers';

const HISTORY_SALES = 20;

const digitsOnly = (value: string): string => value.replace(/\D/g, '');

@Injectable()
export class CustomerRepository {
  constructor(@Inject(REVGAS_CLIENT) private readonly revgas: RevgasClient) {}

  async findAllByPhone(phone: string): Promise<CustomerCandidate[]> {
    const found = await this.revgas.customers.findByPhone(phone);
    return found.map(toCandidate);
  }

  async create(input: NewCustomer): Promise<Customer> {
    const { address } = input;
    try {
      const created = await this.revgas.customers.create({
        name: input.name,
        cpf: digitsOnly(input.cpf),
        phones: [input.phone],
        location: address.street,
        number: address.number,
        neighborhood: address.neighborhood,
        city: address.city,
        state_federation: address.state,
        complement: address.complement,
        landmark: address.landmark,
        postal_code: address.postalCode,
      });
      return toCustomer(created);
    } catch (error) {
      if (error instanceof RevgasDuplicateError) {
        throw new CpfTakenError(error.message);
      }
      if (error instanceof RevgasValidationError) {
        throw new CustomerRejectedError(error.message);
      }
      throw error;
    }
  }

  async history(customerId: number): Promise<CustomerHistory> {
    const [customer, sales] = await Promise.all([
      this.revgas.customers.get(customerId),
      this.revgas.sales.list({ customer_id: customerId, page_size: HISTORY_SALES }),
    ]);

    const candidates = [customer, ...sales.data]
      .map(source => toAddress(source))
      .filter((address): address is Address => address !== null);
    const seen = new Set<string>();
    const addresses = candidates.filter(address => {
      const key = addressKey(address);
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });

    const productIds = [
      ...new Set(sales.data.flatMap(sale => (sale.products ?? []).map(item => item.product_id))),
    ];
    const lastOrder = toLastOrder(sales.data);
    return lastOrder ? { addresses, productIds, lastOrder } : { addresses, productIds };
  }
}
