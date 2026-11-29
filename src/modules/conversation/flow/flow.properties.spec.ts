import { normalizeText } from 'src/utils/text';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Reply } from '../contracts/conversation.types';
import { CPF_STEPS, MAX_QUANTITY, type OrderState } from './flow.types';
import { mulberry32, randomSequence, type Sequence } from './testing/arbitraries';
import { simulate, type Trace } from './testing/simulation';
import { yesNo } from './typed-answers';

const BASE_SEED = Number(process.env.FLOW_PROPERTY_SEED ?? 20261129);
const NUM_RUNS = Number(process.env.FLOW_PROPERTY_RUNS ?? 200);
const CONFIRM_WORDS = ['confirmar', 'confirma', 'confirmo', 'fechar pedido', 'finalizar'];
const CPF_DIGITS = /(?<!\d)\d{3}[\s.]?\d{3}[\s.]?\d{3}[\s./-]?\d{2}(?!\d)/;
const UNREADABLE = /undefined|NaN|\[object/;

type Check = (trace: Trace) => string | null;

function seedOf(run: number): number {
  return BASE_SEED + run;
}

function textsOf(replies: Reply[]): string[] {
  return replies.flatMap(reply => {
    if (reply.type === 'text') return [reply.text];
    if (reply.type === 'buttons') return [reply.body, ...reply.buttons.map(b => b.title)];
    return [
      reply.body,
      reply.buttonText,
      ...reply.sections.flatMap(section => [
        ...(section.title ? [section.title] : []),
        ...section.rows.flatMap(row => [row.title, row.description ?? '']),
      ]),
    ];
  });
}

function confirmsTyped(raw: string): boolean {
  return yesNo(raw) === 'yes' || CONFIRM_WORDS.some(word => normalizeText(raw).includes(word));
}

function authorizesSale(
  before: OrderState | null,
  content: { type: string; [k: string]: unknown },
) {
  if (!before) return false;
  if (before.step === 'summary') {
    if (content.type === 'text') return confirmsTyped(String(content.text));
    if (content.type !== 'choice' || !before.cycleId) return false;
    const expected = `summary:confirm:${before.revision}:${before.cycleId.slice(0, 8)}`;
    return content.id === expected;
  }
  if (before.step === 'saleFailed') return content.type === 'choice' && content.id === 'retry:sale';
  return false;
}

const properties: Record<string, Check> = {
  P1: trace => {
    for (const turn of trace.turns) {
      if (turn.saleCalls.length === 0 || !turn.input) continue;
      if (!authorizesSale(turn.before, turn.input.content)) {
        return `turno ${turn.index}: createSale sem confirmação da revisão atual (passo ${turn.before?.step ?? 'nenhum'}, revisão ${turn.before?.revision})`;
      }
    }
    return null;
  },
  P2: trace => {
    const registered = new Map<string, number>();
    for (const turn of trace.turns) {
      for (const call of turn.saleCalls) {
        if (registered.get(call.cycleId) !== undefined) {
          return `turno ${turn.index}: createSale no ciclo ${call.cycleId} que já tinha venda registrada`;
        }
        if (call.outcome === 'registered') registered.set(call.cycleId, turn.index);
      }
    }
    return null;
  },
  P3: trace => {
    for (const turn of trace.turns) {
      if (turn.thrown) return `turno ${turn.index}: o fluxo lançou ${String(turn.thrown)}`;
      if (turn.replies.length === 0) return `turno ${turn.index}: resposta sem mensagem`;
      const unreadable = textsOf(turn.replies).find(item => UNREADABLE.test(item));
      if (unreadable !== undefined) {
        return `turno ${turn.index}: texto ilegível "${unreadable.slice(0, 80)}"`;
      }
    }
    return null;
  },
  P4: trace => {
    for (const turn of trace.turns) {
      const reply = textsOf(turn.replies).find(item => CPF_DIGITS.test(item));
      if (reply !== undefined)
        return `turno ${turn.index}: CPF na resposta "${reply.slice(0, 80)}"`;
      if (!turn.before || !CPF_STEPS.includes(turn.before.step)) continue;
      const call = turn.aiCalls.find(item => CPF_DIGITS.test(JSON.stringify(item.args)));
      if (call) return `turno ${turn.index}: CPF no argumento de ${call.tool}`;
    }
    return null;
  },
  P5: trace => {
    const valid = (quantity: number) =>
      Number.isInteger(quantity) && quantity > 0 && quantity <= MAX_QUANTITY;
    for (const turn of trace.turns) {
      const quantity = turn.after?.quantity;
      if (quantity !== undefined && !valid(quantity)) {
        return `turno ${turn.index}: quantidade ${quantity} no pedido`;
      }
      const sold = turn.saleCalls.find(call => !valid(call.quantity));
      if (sold) return `turno ${turn.index}: venda com quantidade ${sold.quantity}`;
    }
    return null;
  },
  P6: trace => {
    const uncertain = new Set<string>();
    for (const turn of trace.turns) {
      for (const call of turn.saleCalls) {
        if (uncertain.has(call.cycleId)) {
          return `turno ${turn.index}: createSale no ciclo ${call.cycleId} depois de incerteza`;
        }
        if (call.outcome === 'uncertain') uncertain.add(call.cycleId);
      }
    }
    return null;
  },
};

async function violation(sequence: Sequence, check: Check): Promise<string | null> {
  return check(await simulate(sequence));
}

async function counterexample(check: Check, sequences: Sequence[]): Promise<string | null> {
  for (const [run, sequence] of sequences.entries()) {
    const found = await violation(sequence, check);
    if (found === null) continue;
    let minimal = sequence;
    let changed = true;
    while (changed) {
      changed = false;
      for (let index = minimal.entries.length - 1; index >= 0; index--) {
        const entries = minimal.entries.filter((_, position) => position !== index);
        if (entries.length === 0) continue;
        const candidate = { ...minimal, entries };
        if ((await violation(candidate, check)) !== null) {
          minimal = candidate;
          changed = true;
        }
      }
    }
    const reason = await violation(minimal, check);
    return `semente ${seedOf(run)} (execução ${run}): ${reason}\nsequência mínima: ${JSON.stringify(minimal)}`;
  }
  return null;
}

describe('propriedades do fluxo com sequências aleatórias', () => {
  const sequences: Sequence[] = [];
  const traces: Trace[] = [];

  beforeAll(async () => {
    for (let run = 0; run < NUM_RUNS; run++) {
      const sequence = randomSequence(mulberry32(seedOf(run)));
      sequences.push(sequence);
      traces.push(await simulate(sequence));
    }
  });

  it('as sequências chegam a vendas registradas, incertas e recusadas', () => {
    const calls = traces.flatMap(trace => trace.turns.flatMap(turn => turn.saleCalls));
    const outcomes = new Set(calls.map(call => call.outcome));
    expect(outcomes).toContain('registered');
    expect(outcomes).toContain('uncertain');
    expect(traces.some(trace => trace.turns.some(turn => turn.after?.step === 'summary'))).toBe(
      true,
    );
  });

  it('nenhuma venda sem confirmação da revisão atual', async () => {
    expect(await counterexample(properties.P1, sequences)).toBeNull();
  });

  it('no máximo uma venda por ciclo', async () => {
    expect(await counterexample(properties.P2, sequences)).toBeNull();
  });

  it('toda entrada recebe resposta legível', async () => {
    expect(await counterexample(properties.P3, sequences)).toBeNull();
  });

  it('nenhum CPF em resposta ou na entrada da IA', async () => {
    expect(await counterexample(properties.P4, sequences)).toBeNull();
  });

  it('quantidade sempre inteira, positiva e dentro do limite', async () => {
    expect(await counterexample(properties.P5, sequences)).toBeNull();
  });

  it('incerteza bloqueia nova venda no ciclo', async () => {
    const withoutHandoffFailures = sequences.map(sequence => ({
      ...sequence,
      entries: sequence.entries.filter(
        entry => !(entry.kind === 'fail' && entry.tool === 'requestHandoff'),
      ),
    }));
    expect(await counterexample(properties.P6, withoutHandoffFailures)).toBeNull();
  });

  it.fails('incerteza seguida de falha do handoff devolve o pedido ao resumo e libera nova venda no ciclo (bug aberto)', async () => {
    const minimal: Sequence = {
      knownCustomer: true,
      entries: [
        { kind: 'text', text: 'sim' },
        { kind: 'pick', index: 0 },
        { kind: 'text', text: '1' },
        { kind: 'pick', index: 1 },
        { kind: 'pick', index: 2 },
        { kind: 'fail', tool: 'requestHandoff', mode: 'generic' },
        { kind: 'fail', tool: 'createSale', mode: 'uncertain' },
        { kind: 'text', text: 'confirmar' },
        { kind: 'pick', index: 0 },
        { kind: 'pick', index: 0 },
      ],
    };
    expect(await violation(minimal, properties.P6)).toBeNull();
  });
});
