import { type FlowTools, MAX_CPF_ATTEMPTS } from '../flow/flow.types';
import { STUCK_AFTER } from '../flow/understanding/free-text';
import { OFFENSE_AFTER } from '../flow/understanding/intent/intent';
import type { ConversationRepository } from '../state/conversation.repository';
import type { Track } from './flow-tools-metrics';

type IdentityTools = Pick<
  FlowTools,
  | 'verifiedCustomer'
  | 'markVerified'
  | 'registerCpfMismatch'
  | 'isBlocked'
  | 'registerMisunderstood'
  | 'resetMisunderstood'
  | 'registerOffense'
>;

export function identityTools(
  conversations: ConversationRepository,
  phone: string,
  track: Track,
): IdentityTools {
  return {
    verifiedCustomer: phone => conversations.verifiedCustomer(phone),
    markVerified: (phone, customerId) => conversations.markVerified(phone, customerId),
    registerCpfMismatch: async phone => {
      const amount = await conversations.registerCpfMismatch(phone);
      track({ name: 'cpf', outcome: 'mismatch', amount });
      if (amount >= MAX_CPF_ATTEMPTS) track({ name: 'cpf', outcome: 'blocked', amount });
      return amount;
    },
    isBlocked: async phone => {
      const blocked = await conversations.isBlocked(phone);
      if (blocked) track({ name: 'cpf', outcome: 'blocked_hit', amount: MAX_CPF_ATTEMPTS });
      return blocked;
    },
    registerMisunderstood: async () => {
      const count = await conversations.registerMisunderstood(phone);
      if (count >= STUCK_AFTER) track({ name: 'handoff_offered', reason: 'stuck' });
      return count;
    },
    resetMisunderstood: () => conversations.resetMisunderstood(phone),
    registerOffense: async () => {
      const count = await conversations.registerOffense(phone);
      if (count >= OFFENSE_AFTER) track({ name: 'handoff_offered', reason: 'offense' });
      return count;
    },
  };
}
