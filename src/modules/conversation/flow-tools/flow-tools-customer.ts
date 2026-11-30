import type { PinoLogger } from 'nestjs-pino';
import type { CustomerRepository } from '../../customer/customer.repository';
import type { FlowTools } from '../flow/flow.types';
import { type Track, trackCustomerFailure } from './flow-tools-metrics';

type CustomerTools = Pick<FlowTools, 'findCustomers' | 'createCustomer' | 'customerHistory'>;

export function customerTools(
  customers: CustomerRepository,
  logger: PinoLogger,
  track: Track,
): CustomerTools {
  return {
    findCustomers: phone => customers.findAllByPhone(phone),
    createCustomer: async input => {
      try {
        const created = await customers.create(input);
        track({ name: 'customer_registration', outcome: 'created' });
        return created;
      } catch (error) {
        trackCustomerFailure(logger, error, track);
        throw error;
      }
    },
    customerHistory: customerId => customers.history(customerId),
  };
}
