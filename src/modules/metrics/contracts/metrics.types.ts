import type { RevgasErrorKind } from 'src/core/errors/revgas/revgas.errors';
import type { WhatsappErrorKind } from 'src/core/errors/whatsapp/whatsapp.errors';
import type { Step } from 'src/modules/conversation/flow/flow.types';
import type { HandoffReason, HandoffStatus } from 'src/modules/handoff/contracts/handoff.types';

export type CommercialField = 'product' | 'quantity' | 'payment' | 'address';

type Cycle = { cycleId?: string };
export type MetricEvent = Cycle &
  (
    | { name: 'turn'; prevStep?: Step; step?: Step; durationMs: number }
    | { name: 'reminder_sent'; step: Step }
    | {
        name: 'sale';
        outcome: 'created' | 'failed' | 'rejected';
        reason: 'direct' | 'recovered' | RevgasErrorKind | 'unexpected';
      }
    | {
        name: 'customer_registration';
        outcome: 'created' | 'duplicate' | 'rejected' | 'failed';
        reason?: RevgasErrorKind | 'unexpected';
      }
    | { name: 'order_cancelled' }
    | { name: 'not_understood'; step: Step }
    | { name: 'purchase_started'; reason: 'new' | 'recurring' | 'unknown' }
    | { name: 'handoff'; outcome: HandoffStatus; reason: HandoffReason }
    | { name: 'handoff_offered'; reason: 'stuck' | 'offense' }
    | { name: 'quantity_limit'; reason: 'max' | 'stock' }
    | { name: 'payment_options_unavailable'; amount: number }
    | { name: 'emergency'; reason: 'agent_route' }
    | {
        name: 'rag';
        outcome: 'answered' | 'unknown';
        reason?: 'no_match' | 'not_in_sources' | 'rejected' | 'unavailable';
        durationMs: number;
      }
    | {
        name: 'ai_call';
        outcome: 'allowed' | 'limited';
        reason: 'interpret' | 'read_name' | 'address' | 'question';
        amount: number;
      }
    | { name: 'order_status'; outcome: 'found' | 'none' }
    | { name: 'cpf'; outcome: 'mismatch' | 'blocked' | 'blocked_hit'; amount: number }
    | { name: 'identity_check'; outcome: 'verified' | 'failed' | 'owner_changed' }
    | {
        name: 'sale_outcome_unknown';
        reason: 'timeout' | 'server_error' | 'invalid_response' | 'other';
        isSimulated: boolean;
      }
    | {
        name: 'handoff_assumed' | 'handoff_resolved' | 'handoff_expired' | 'handoff_left';
        handoffId: string;
        durationMs: number;
      }
    | {
        name: 'conversation_resolved';
        outcome: 'registered' | 'cancelled' | 'human_resolved' | 'handoff_expired';
      }
    | { name: 'handoff_queue_snapshot'; amount: number; durationMs?: number }
    | { name: 'summary_confirmation_rejected'; reason: 'stale_revision' }
    | { name: 'summary_changed'; fields: CommercialField[] }
    | {
        name: 'desk_forward_failed';
        reason: 'message' | 'emergency' | 'handoff' | 'handoff_uncertain' | 'handoff_cleanup';
      }
    | { name: 'reply_failed'; reason: WhatsappErrorKind | 'unexpected'; amount: number }
  );
