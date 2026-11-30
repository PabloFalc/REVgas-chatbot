import type { PinoLogger } from 'nestjs-pino';
import { CpfTakenError, CustomerRejectedError } from '../../customer/contracts/customer.types';
import { registrationFailureReason } from '../../customer/registration-failure';
import type { MetricEvent } from '../../metrics/contracts/metrics.types';

export type Track = (event: MetricEvent) => void;

export function resolvedOutcome(event: MetricEvent): 'registered' | 'cancelled' | null {
  if (event.name === 'order_cancelled') return 'cancelled';
  if (event.name === 'sale' && event.outcome === 'created') return 'registered';
  return null;
}

export function trackCustomerFailure(
  logger: PinoLogger,
  error: unknown,
  track: (event: MetricEvent) => void,
): void {
  if (error instanceof CpfTakenError) {
    track({ name: 'customer_registration', outcome: 'duplicate' });
    return;
  }
  if (error instanceof CustomerRejectedError) {
    track({ name: 'customer_registration', outcome: 'rejected' });
    return;
  }
  const reason = registrationFailureReason(error);
  track({ name: 'customer_registration', outcome: 'failed', reason });
  logger.warn(
    { component: 'customer', event: 'customer_registration_failed', reason },
    'Falha ao cadastrar o cliente na RevGás',
  );
}
