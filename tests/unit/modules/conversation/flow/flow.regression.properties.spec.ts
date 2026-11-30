import type { Reply } from 'src/modules/conversation/contracts/conversation.types';
import type { FlowTools } from 'src/modules/conversation/flow/flow.types';
import { describe, expect, it } from 'vitest';
import {
  type Entry,
  mulberry32,
  randomSequence,
  type Sequence,
} from '../../../../support/modules/conversation/flow/testing/arbitraries';
import { FAKE_PHONE } from '../../../../support/modules/conversation/flow/testing/fake-tools';
import {
  simulate,
  type Trace,
} from '../../../../support/modules/conversation/flow/testing/simulation';

const BASE_SEED = Number(process.env.FLOW_PROPERTY_SEED ?? 20261129);
const NUM_RUNS = Number(process.env.FLOW_PROPERTY_RUNS ?? 200);

const OWNER_CPF = '52998224725';
const PRIVATE_MARKERS = [
  'Zeferino',
  'Quintanilha',
  'Travessa Sigilosa',
  'Bairro Reservado',
  '7770017',
];

const privateAddress = {
  street: 'Travessa Sigilosa',
  number: '777',
  neighborhood: 'Bairro Reservado',
  city: 'Teresina',
  state: 'PI',
};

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

function unverifiedOwner(onVerified: () => void): Partial<FlowTools> {
  let verified = false;
  return {
    findCustomers: async phone =>
      phone === FAKE_PHONE
        ? [{ id: 1, name: 'Zeferino Quintanilha', cpf: OWNER_CPF, tagId: null }]
        : [],
    verifiedCustomer: async () => (verified ? 1 : null),
    markVerified: async (_phone, customerId) => {
      if (customerId === 1) {
        verified = true;
        onVerified();
      }
    },
    customerHistory: async () => ({
      addresses: [privateAddress],
      productIds: [1],
      lastOrder: { productId: 1, quantity: 1, paymentType: 'PIX', address: privateAddress },
    }),
    latestOrderStatus: async () => ({ saleId: 7770017, status: 'PENDING' }),
  };
}

interface IdentityRun {
  trace: Trace;
  verifiedAt: number | null;
}

async function identityRun(sequence: Sequence): Promise<IdentityRun> {
  let turn = 0;
  let verifiedAt: number | null = null;
  const trace = await simulate(
    { ...sequence, knownCustomer: true },
    {
      beforeTurn: index => {
        turn = index;
      },
      tools: unverifiedOwner(() => {
        verifiedAt ??= turn;
      }),
    },
  );
  return { trace, verifiedAt };
}

function leakBeforeVerification(run: IdentityRun): string | null {
  for (const turn of run.trace.turns) {
    if (run.verifiedAt !== null && turn.index >= run.verifiedAt) return null;
    const leaked = textsOf(turn.replies).find(item =>
      PRIVATE_MARKERS.some(marker => item.includes(marker)),
    );
    if (leaked !== undefined) return `turno ${turn.index}: "${leaked.slice(0, 80)}"`;
  }
  return null;
}

describe('nenhum dado do cadastro antes do CPF confirmado (INV-06, CRG-13)', () => {
  it('nome, endereço e pedido do titular não aparecem em respostas anteriores à verificação', async () => {
    const runs: IdentityRun[] = [];
    for (let run = 0; run < NUM_RUNS; run++) {
      runs.push(await identityRun(randomSequence(mulberry32(BASE_SEED + run))));
    }

    const askedForCpf = runs.filter(run =>
      run.trace.turns.some(turn => turn.after?.step === 'confirmCpf'),
    );
    const verified = runs.filter(run => run.verifiedAt !== null);
    expect(askedForCpf.length).toBeGreaterThan(0);
    expect(verified.length).toBeGreaterThan(0);

    const leaks = runs
      .map((run, index) => ({ index, leak: leakBeforeVerification(run) }))
      .filter(item => item.leak !== null);
    expect(leaks).toEqual([]);
  });

  it('sem o CPF, perguntar pelo pedido só pede a confirmação de identidade', async () => {
    const run = await identityRun({
      knownCustomer: true,
      entries: [{ kind: 'text', text: 'cadê meu pedido?' }],
    });

    expect(run.verifiedAt).toBeNull();
    expect(leakBeforeVerification(run)).toBeNull();
    expect(run.trace.turns[0].after?.step).toBe('confirmCpf');
  });
});

const say = (text: string): Entry => ({ kind: 'text', text });
const choose = (id: string): Entry => ({ kind: 'choice', id });

const TO_SUMMARY: Entry[] = [
  say('oi'),
  choose('address:0'),
  choose('product:1'),
  choose('qty:1'),
  choose('pay:PIX'),
];

const CHANGES: Record<string, Entry[]> = {
  endereço: [choose('summary:fix'), choose('fix:address'), choose('address:1')],
  produto: [choose('summary:fix'), choose('fix:product'), choose('product:2'), choose('qty:1')],
  quantidade: [choose('summary:fix'), choose('fix:quantity'), choose('qty:2')],
  pagamento: [
    choose('summary:fix'),
    choose('fix:payment'),
    choose('pay:MONEY'),
    choose('change:no'),
  ],
};

async function summaryAfter(entries: Entry[]) {
  const trace = await simulate({ knownCustomer: true, entries });
  const last = trace.turns[trace.turns.length - 1];
  return { trace, last };
}

describe('alteração do pedido invalida a confirmação anterior (INV-02, CRG-09)', () => {
  it('o resumo inicial é a revisão 1, base das mudanças abaixo', async () => {
    const { last } = await summaryAfter(TO_SUMMARY);
    expect(last.after?.step).toBe('summary');
    expect(last.after?.revision).toBe(1);
  });

  it.each(Object.keys(CHANGES))(
    'mudança de %s: confirmar a revisão antiga não vende',
    async name => {
      const change = CHANGES[name];
      const changed = await summaryAfter([...TO_SUMMARY, ...change]);
      expect(changed.last.after?.step).toBe('summary');
      expect(changed.last.after?.revision).toBeGreaterThan(1);

      const stale = await summaryAfter([
        ...TO_SUMMARY,
        ...change,
        { kind: 'confirm', revision: 1, cycle: 'current' },
      ]);

      expect(stale.last.saleCalls).toEqual([]);
      expect(stale.last.after?.step).toBe('summary');
      expect(stale.last.after?.revision).toBe(changed.last.after?.revision);
    },
  );

  it('em sequências aleatórias de mudanças, só a revisão atual vende', async () => {
    const names = Object.keys(CHANGES);
    for (let run = 0; run < NUM_RUNS; run++) {
      const rng = mulberry32(BASE_SEED + run);
      const picks = 1 + Math.floor(rng() * 3);
      const entries: Entry[] = [...TO_SUMMARY];
      for (let index = 0; index < picks; index++) {
        entries.push(...CHANGES[names[Math.floor(rng() * names.length)]]);
      }
      const reached = await summaryAfter(entries);
      const current = reached.last.after?.revision ?? 0;
      expect(current).toBeGreaterThan(1);

      const stale = await summaryAfter([
        ...entries,
        { kind: 'confirm', revision: current - 1, cycle: 'current' },
      ]);
      expect(stale.last.saleCalls, `semente ${BASE_SEED + run}`).toEqual([]);

      const fresh = await summaryAfter([
        ...entries,
        { kind: 'confirm', revision: current, cycle: 'current' },
      ]);
      expect(fresh.last.saleCalls.map(call => call.outcome)).toEqual(['registered']);
    }
  });
});
