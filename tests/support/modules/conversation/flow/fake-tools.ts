import type { Interpretation, NameReading } from 'src/modules/assistant/contracts/assistant.types';
import type { BasePrice } from 'src/modules/catalog/contracts/catalog.types';
import type { FlowTools } from 'src/modules/conversation/flow/flow.types';
import type { HandoffOutcome, ServiceHoursInfo } from 'src/modules/handoff/contracts/handoff.types';
import type { KnowledgeAnswer } from 'src/modules/knowledge/contracts/knowledge.types';
import type { MetricEvent } from 'src/modules/metrics/contracts/metrics.types';
import type { SaleAttemptStatus } from 'src/modules/order/contracts/order.types';

export const FAKE_PHONE = '5586999990000';
export const FAKE_NOW = new Date('2026-10-21T12:00:00-03:00');

export interface FakeCall {
  name: string;
  args: unknown[];
}

export type FakeTools = FlowTools & { calls: FakeCall[] };

type Recorder = ReturnType<typeof recorderFor>;

interface Seed {
  customer: { id: number; name: string; cpf: string; tagId: null };
  addresses: {
    street: string;
    number: string;
    neighborhood: string;
    city: string;
    state: string;
  }[];
}

function recorderFor(calls: FakeCall[]) {
  return <T>(name: string, value: T) => {
    return async (...args: unknown[]): Promise<T> => {
      calls.push({ name, args });
      return value;
    };
  };
}

function seedData(): Seed {
  return {
    customer: { id: 1, name: 'Maria da Silva', cpf: '12345678909', tagId: null },
    addresses: [
      {
        street: 'Rua das Flores',
        number: '120',
        neighborhood: 'Centro',
        city: 'Teresina',
        state: 'PI',
      },
      {
        street: 'Av. Frei Serafim',
        number: '900',
        neighborhood: 'Centro',
        city: 'Teresina',
        state: 'PI',
      },
    ],
  };
}

function customerFakes(calls: FakeCall[], record: Recorder, { customer, addresses }: Seed) {
  return {
    findCustomers: async (phone: string) => {
      calls.push({ name: 'findCustomers', args: [phone] });
      return phone === FAKE_PHONE ? [customer] : [];
    },
    createCustomer: record('createCustomer', { ...customer, id: 2 }),
    customerHistory: record('customerHistory', { addresses, productIds: [2] }),
  };
}

function identityFakes(calls: FakeCall[], record: Recorder, { customer }: Seed) {
  const identities = new Map<string, number>([[FAKE_PHONE, customer.id]]);
  return {
    verifiedCustomer: async (phone: string) => {
      calls.push({ name: 'verifiedCustomer', args: [phone] });
      return identities.get(phone) ?? null;
    },
    markVerified: async (phone: string, customerId: number) => {
      calls.push({ name: 'markVerified', args: [phone, customerId] });
      identities.set(phone, customerId);
    },
    registerCpfMismatch: record('registerCpfMismatch', 1),
    isBlocked: record('isBlocked', false),
    registerMisunderstood: record('registerMisunderstood', 1),
    resetMisunderstood: record('resetMisunderstood', undefined),
    registerOffense: record('registerOffense', 1),
  };
}

function understandingFakes(record: Recorder, { addresses }: Seed) {
  return {
    addressFromCep: record('addressFromCep', { ...addresses[0], number: undefined }),
    addressFromText: record('addressFromText', addresses[0]),
    answerQuestion: record('answerQuestion', {
      kind: 'unknown',
      reason: 'no_match',
    } as KnowledgeAnswer),
    knowledgeTopics: record('knowledgeTopics', [] as string[]),
    interpret: record('interpret', null as Interpretation | null),
    readName: record('readName', null as NameReading | null),
  };
}

function catalogFakes(calls: FakeCall[], record: Recorder) {
  return {
    basePrices: record('basePrices', [] as BasePrice[]),
    listProducts: record('listProducts', [
      { id: 1, name: 'Botijão P13' },
      { id: 2, name: 'Botijão P45' },
      { id: 3, name: 'Água mineral 20L' },
    ]),
    listPaymentOptions: record('listPaymentOptions', [
      { type: 'PIX', label: 'Pix' },
      { type: 'MONEY', label: 'Dinheiro' },
      { type: 'CARTAO_DE_CREDITO', label: 'Cartão de crédito' },
    ]),
    quote: async (...args: unknown[]) => {
      calls.push({ name: 'quote', args });
      const quantity = args[3] as number;
      return { unitPrice: 110, total: 110 * quantity };
    },
  };
}

function orderFakes(record: Recorder) {
  return {
    latestOrderStatus: record('latestOrderStatus', null),
    createSale: record('createSale', 4521),
    saleAttemptStatus: record('saleAttemptStatus', null as SaleAttemptStatus | null),
    markAttemptStale: record('markAttemptStale', undefined),
    findRecentSale: record('findRecentSale', null as number | null),
    checkpoint: record('checkpoint', undefined),
  };
}

function handoffFakes(record: Recorder) {
  return {
    requestHandoff: record('requestHandoff', {
      status: 'queued',
      open: true,
      nextOpening: null,
    } as HandoffOutcome),
    serviceHours: record('serviceHours', {
      open: true,
      nextOpening: null,
      windows: [],
    } as ServiceHoursInfo),
  };
}

export function createFakeTools(overrides: Partial<FlowTools> = {}): FakeTools {
  const calls: FakeCall[] = [];
  const record = recorderFor(calls);
  const seed = seedData();

  const base = {
    phone: FAKE_PHONE,
    track: (event: MetricEvent) => {
      calls.push({ name: 'track', args: [event] });
    },
    ...customerFakes(calls, record, seed),
    ...identityFakes(calls, record, seed),
    ...understandingFakes(record, seed),
    ...catalogFakes(calls, record),
    ...orderFakes(record),
    ...handoffFakes(record),
    storePhone: '86999990000',
    demo: false,
    mvpNotice: false,
    now: () => FAKE_NOW,
  } satisfies FlowTools;

  return { ...base, ...overrides, calls };
}
