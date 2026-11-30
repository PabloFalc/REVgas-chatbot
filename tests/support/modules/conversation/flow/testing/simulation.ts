import type { Reply } from 'src/modules/conversation/contracts/conversation.types';
import { runFlow } from 'src/modules/conversation/flow/flow';
import type { FlowInput, FlowTools, OrderState } from 'src/modules/conversation/flow/flow.types';
import type { CycleReference, Entry, Sequence } from './arbitraries';
import { FAKE_PHONE } from './fake-tools';
import { createFailures, type Failures } from './simulated-failures';
import { createSaleLedger, type SaleCall } from './simulated-sales';
import { type AiCall, buildTurnTools, type TurnRecord } from './simulation-tools';

export const NEW_CUSTOMER_PHONE = '5586988880000';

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

export interface SimulateOptions {
  tools?: Partial<FlowTools>;
  beforeTurn?: (index: number) => void;
}

interface Session {
  phone: string;
  cycles: string[];
  failures: Failures;
  saleTools: ReturnType<typeof createSaleLedger>;
  options: SimulateOptions;
}

interface TurnOutcome {
  turn: Turn;
  state: OrderState | null;
  replies: Reply[] | null;
}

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

function inputFor(entry: Entry, phone: string, cycles: string[], lastReplies: Reply[]): FlowInput {
  if (entry.kind === 'text') return { phone, content: { type: 'text', text: entry.text } };
  if (entry.kind === 'choice') {
    return { phone, content: { type: 'choice', id: entry.id, title: entry.id } };
  }
  if (entry.kind === 'confirm') {
    const id = confirmIdFor(entry.revision, entry.cycle, cycles);
    return { phone, content: { type: 'choice', id, title: 'Confirmar' } };
  }
  if (entry.kind === 'pick') {
    const options = choicesOf(lastReplies);
    const id = options[entry.index % Math.max(options.length, 1)];
    if (id === undefined) return { phone, content: { type: 'text', text: 'oi' } };
    return { phone, content: { type: 'choice', id, title: id } };
  }
  return { phone, content: { type: 'unsupported', originalType: 'image' } };
}

type PlayTurnInput = {
  session: Session;
  index: number;
  entry: Entry;
  state: OrderState | null;
  lastReplies: Reply[];
};

async function playTurn({
  session,
  index,
  entry,
  state,
  lastReplies,
}: PlayTurnInput): Promise<TurnOutcome> {
  const { phone, cycles, failures, options } = session;
  const cycleId: string = state?.cycleId ?? cycleIdOf(cycles.length + 1);
  if (cycleId !== cycles[cycles.length - 1]) cycles.push(cycleId);

  const record: TurnRecord = { saleCalls: [], aiCalls: [], handoffReasons: [] };
  const tools = buildTurnTools(
    {
      ...options.tools,
      phone,
      cycleId,
      ...session.saleTools(cycleId, record.saleCalls),
    },
    failures,
    record,
  );
  const input = inputFor(entry, phone, cycles, lastReplies);
  const turn: Turn = {
    index,
    entry,
    input,
    before: state,
    after: state,
    cycleId,
    replies: [],
    ...record,
  };
  try {
    const result = await runFlow(state, input, tools);
    const next = result.state ? { ...result.state, cycleId } : null;
    turn.replies = result.replies;
    turn.after = next;
    return { turn, state: next, replies: result.replies };
  } catch (error) {
    turn.thrown = error;
    return { turn, state, replies: null };
  }
}

export async function simulate(sequence: Sequence, options: SimulateOptions = {}): Promise<Trace> {
  const failures = createFailures();
  const session: Session = {
    phone: sequence.knownCustomer ? FAKE_PHONE : NEW_CUSTOMER_PHONE,
    cycles: [],
    failures,
    saleTools: createSaleLedger(failures),
    options,
  };
  let state: OrderState | null = null;
  let lastReplies: Reply[] = [];
  const turns: Turn[] = [];

  for (const [index, entry] of sequence.entries.entries()) {
    if (entry.kind === 'fail') {
      failures.arm(entry.tool, entry.mode);
      continue;
    }
    if (entry.kind === 'expire') {
      state = null;
      continue;
    }
    options.beforeTurn?.(index);
    const outcome = await playTurn({
      session,
      index,
      entry,
      state,
      lastReplies,
    });
    state = outcome.state;
    lastReplies = outcome.replies ?? lastReplies;
    turns.push(outcome.turn);
  }
  return { sequence, turns };
}
