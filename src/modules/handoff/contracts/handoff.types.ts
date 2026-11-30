import type { Opening, ServiceWindow } from 'src/utils/time/service-hours';

export type HandoffReason =
  | 'customer_request'
  | 'emergency'
  | 'sale_failed'
  | 'sale_rejected'
  | 'sale_uncertain'
  | 'sale_cancellation'
  | 'quantity_limit'
  | 'identity_failure';

export type HandoffLabel =
  | 'emergency'
  | 'sale-failure'
  | 'sale-cancellation'
  | 'needs-review'
  | 'customer-request';

export type HandoffPriority = 'urgent' | 'high' | 'normal';

export interface HandoffTicketMeta {
  label: HandoffLabel;
  priority: HandoffPriority;
}

export interface HandoffOrderSummary {
  stepLabel: string;
  identityConfirmed: boolean;
  newCustomer: boolean;
  customerName?: string;
  product?: string;
  quantity?: number;
  address?: string;
  payment?: string;
  total?: number;
}

export interface HandoffRequest {
  phone: string;
  reason: HandoffReason;
  summary: HandoffOrderSummary | null;
  cycleId?: string;
}

export type HandoffStatus = 'queued' | 'alreadyQueued' | 'active' | 'unavailable';

export interface HandoffOutcome {
  status: HandoffStatus;
  open: boolean;
  nextOpening: Opening | null;
}

export interface ServiceHoursInfo {
  open: boolean;
  nextOpening: Opening | null;
  windows: ServiceWindow[];
}

export type DeskInbound =
  | { type: 'text'; text: string }
  | { type: 'choice'; title: string }
  | { type: 'unsupported'; originalType?: string };

export type DeskEvent =
  | {
      kind: 'agentMessage';
      messageId: number;
      conversationId: number;
      inboxId: number;
      phone: string | null;
      agentName: string;
      content: string;
    }
  | {
      kind: 'conversationResolved';
      conversationId: number;
      inboxId: number;
      phone: string | null;
    };

export interface HandoffState {
  status: 'opening' | 'queued' | 'active';
  conversationId: number;
  reason: HandoffReason | 'agent';
  since: string;
  emergency?: boolean;
  handoffId?: string;
  cycleId?: string;
  requestedAt?: string;
  assumedAt?: string;
  lastAgentAt?: string;
  resolvedAt?: string;
  expiredAt?: string;
  queueReplies?: number;
}

export interface DeskThread {
  conversationId: number;
}

export interface DeskContact {
  contactId: number;
  sourceId: string;
}
