import {
  RevgasUnauthorizedError,
  RevgasUnknownOutcomeError,
} from 'src/core/erros/revgas/revgas.errors';
import {
  SaleAlreadyRegisteredError,
  type SaleAttemptStatus,
  SaleAttemptStoreError,
  type SaleOrder,
  SaleRejectedError,
  SaleUncertainError,
} from 'src/modules/order/contracts/order.types';
import type { Reply } from '../../contracts/conversation.types';
import { runFlow } from '../flow';
import type { FlowInput, FlowTools, OrderState } from '../flow.types';
import {
  type CycleReference,
  type Entry,
  FAILABLE_TOOLS,
  type FailableTool,
  type FailureMode,
  type Sequence,
} from './arbitraries';
import { createFakeTools, FAKE_PHONE } from './fake-tools';

export const NEW_CUSTOMER_PHONE = '5586988880000';
export const AI_TOOLS = ['interpret', 'readName', 'answerQuestion', 'addressFromText'] as const;

export type SaleOutcome = 'registered' | SaleAttemptStatus | 'store' | 'generic' | 'blocked';

export interface SaleCall {
  cycleId: string;
  customerId: number;
  quantity: number;
  outcome: SaleOutcome;
}

export interface AiCall {
  tool: (typeof AI_TOOLS)[number];
  args: unknown[];
}

export interface Turn {
  index: number;
  entry: Entry;
  input: FlowInput | null;
  before: OrderState | null;
  after: OrderState | null;
  cycleId: string;
  replies: Reply[];
  saleCalls: SaleCall[];
  aiCalls: AiCall[];
  handoffReasons: string[];
  thrown?: unknown;
}

export interface Trace {
  sequence: Sequence;
  turns: Turn[];
}

interface Attempt {
  status: SaleAttemptStatus;
  customerId: number;
  saleId?: number;
}

const SALE_ID_START = 4500;

function cycleIdOf(counter: number): string {
  return `${counter.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`;
}

function choicesOf(replies: Reply[]): string[] {
  return replies.flatMap(reply => {
    if (reply.type === 'buttons') return reply.buttons.map(button => button.id);
    if (reply.type === 'list') return reply.sections.flatMap(s => s.rows.map(row => row.id));
    return [];
  });
}

function confirmIdFor(revision: number, reference: CycleReference, cycles: string[]): string {
  const current = cycles[cycles.length - 1];
  const previous = cycles.length > 1 ? cycles[cycles.length - 2] : 'deadbeef';
  const cycle =
    reference === 'current' ? current : reference === 'previous' ? previous : 'cafe0000';
  return `summary:confirm:${revision}:${(cycle ?? 'deadbeef').slice(0, 8)}`;
}

function failureError(tool: FailableTool, mode: FailureMode): Error {
  if (tool === 'createSale' && mode === 'uncertain') {
    return new RevgasUnknownOutcomeError('timeout simulado', 'timeout');
  }
  if (tool === 'createSale' && mode === 'rejected') return new SaleRejectedError('recusada');
  if (tool === 'createSale' && mode === 'failed') {
    return new RevgasUnauthorizedError('não autorizado');
  }
  if (tool === 'createSale' && mode === 'store') {
    return new SaleAttemptStoreError('banco indisponível');
  }
  return new Error(`falha simulada em ${tool}`);
}

export interface SimulateOptions {
  tools?: Partial<FlowTools>;
  beforeTurn?: (index: number) => void;
}

export async function simulate(sequence: Sequence, options: SimulateOptions = {}): Promise<Trace> {
  const phone = sequence.knownCustomer ? FAKE_PHONE : NEW_CUSTOMER_PHONE;
  const armed = new Map<FailableTool, FailureMode[]>();
  const attempts = new Map<string, Attempt>();
  const cycles: string[] = [];
  let nextSale = SALE_ID_START;
  let state: OrderState | null = null;
  let lastReplies: Reply[] = [];
  const turns: Turn[] = [];

  const takeFailure = (tool: FailableTool): FailureMode | null => {
    const queue = armed.get(tool);
    return queue?.shift() ?? null;
  };

  for (const [index, entry] of sequence.entries.entries()) {
    if (entry.kind === 'fail') {
      armed.set(entry.tool, [...(armed.get(entry.tool) ?? []), entry.mode]);
      continue;
    }
    const before = state;
    if (entry.kind === 'expire') {
      state = null;
      continue;
    }
    options.beforeTurn?.(index);
    const cycleId: string = state?.cycleId ?? cycleIdOf(cycles.length + 1);
    if (cycleId !== cycles[cycles.length - 1]) cycles.push(cycleId);

    const saleCalls: SaleCall[] = [];
    const aiCalls: AiCall[] = [];
    const handoffReasons: string[] = [];

    const base = createFakeTools({
      ...options.tools,
      phone,
      cycleId,
      createSale: async (order: SaleOrder) => {
        const call: SaleCall = {
          cycleId,
          customerId: order.customerId,
          quantity: order.quantity,
          outcome: 'generic',
        };
        saleCalls.push(call);
        const failure = takeFailure('createSale');
        if (failure === 'store') {
          call.outcome = 'store';
          throw failureError('createSale', failure);
        }
        const blocked = [...attempts.entries()].some(
          ([other, attempt]) =>
            other !== cycleId &&
            attempt.customerId === order.customerId &&
            attempt.status === 'uncertain',
        );
        if (blocked) {
          call.outcome = 'blocked';
          throw new SaleUncertainError('Tentativa incerta recente do mesmo cliente');
        }
        const existing = attempts.get(cycleId);
        if (existing?.status === 'registered' && existing.saleId !== undefined) {
          call.outcome = 'registered';
          throw new SaleAlreadyRegisteredError(existing.saleId);
        }
        if (existing && existing.status !== 'failed') {
          call.outcome = existing.status;
          throw new SaleUncertainError(`Tentativa ${existing.status} neste ciclo`);
        }
        const attempt: Attempt = { status: 'pending', customerId: order.customerId };
        attempts.set(cycleId, attempt);
        if (failure === null) {
          attempt.status = 'registered';
          attempt.saleId = nextSale++;
          call.outcome = 'registered';
          return attempt.saleId;
        }
        attempt.status =
          failure === 'rejected' ? 'rejected' : failure === 'failed' ? 'failed' : 'uncertain';
        call.outcome = attempt.status;
        throw failureError('createSale', failure);
      },
      saleAttemptStatus: async () => {
        const failure = takeFailure('saleAttemptStatus');
        if (failure) throw failureError('saleAttemptStatus', failure);
        return attempts.get(cycleId)?.status ?? null;
      },
      markAttemptStale: async () => {
        const attempt = attempts.get(cycleId);
        if (attempt?.status === 'pending') attempt.status = 'uncertain';
      },
      findRecentSale: async () => {
        const failure = takeFailure('findRecentSale');
        if (failure) throw failureError('findRecentSale', failure);
        return null;
      },
      requestHandoff: async request => {
        const failure = takeFailure('requestHandoff');
        if (failure) throw failureError('requestHandoff', failure);
        handoffReasons.push(request.reason);
        return { status: 'queued', open: true, nextOpening: null };
      },
    });

    const tools: FlowTools = base;
    for (const name of FAILABLE_TOOLS) {
      if (name === 'createSale') continue;
      if (['saleAttemptStatus', 'findRecentSale', 'requestHandoff'].includes(name)) continue;
      const original = tools[name] as (...args: unknown[]) => Promise<unknown>;
      (tools as unknown as Record<string, unknown>)[name] = async (...args: unknown[]) => {
        const failure = takeFailure(name);
        if (failure) throw failureError(name, failure);
        if ((AI_TOOLS as readonly string[]).includes(name)) {
          aiCalls.push({ tool: name as AiCall['tool'], args });
        }
        return original.apply(tools, args);
      };
    }

    let input: FlowInput | null;
    if (entry.kind === 'text') {
      input = { phone, content: { type: 'text', text: entry.text } };
    } else if (entry.kind === 'choice') {
      input = { phone, content: { type: 'choice', id: entry.id, title: entry.id } };
    } else if (entry.kind === 'confirm') {
      const id = confirmIdFor(entry.revision, entry.cycle, cycles);
      input = { phone, content: { type: 'choice', id, title: 'Confirmar' } };
    } else if (entry.kind === 'pick') {
      const options = choicesOf(lastReplies);
      const id = options[entry.index % Math.max(options.length, 1)];
      input =
        id === undefined
          ? { phone, content: { type: 'text', text: 'oi' } }
          : { phone, content: { type: 'choice', id, title: id } };
    } else {
      input = { phone, content: { type: 'unsupported', originalType: 'image' } };
    }

    const turn: Turn = {
      index,
      entry,
      input,
      before,
      after: state,
      cycleId,
      replies: [],
      saleCalls,
      aiCalls,
      handoffReasons,
    };
    try {
      const result = await runFlow(state, input, tools);
      state = result.state ? { ...result.state, cycleId } : null;
      lastReplies = result.replies;
      turn.replies = result.replies;
      turn.after = state;
    } catch (error) {
      turn.thrown = error;
    }
    turns.push(turn);
  }
  return { sequence, turns };
}
