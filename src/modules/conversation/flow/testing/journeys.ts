import type { FlowTools } from '../flow.types';
import type { Entry, Sequence } from './arbitraries';

export interface Journey {
  name: string;
  sequence: Sequence;
  tools?: () => Partial<FlowTools>;
  sales?: string[];
}

const say = (text: string): Entry => ({ kind: 'text', text });
const pick = (id: string): Entry => ({ kind: 'choice', id });
const confirm = (revision = 1, cycle: 'current' | 'previous' | 'unknown' = 'current'): Entry => ({
  kind: 'confirm',
  revision,
  cycle,
});
const fail = (
  tool: 'createSale',
  mode: 'uncertain' | 'rejected' | 'failed' | 'generic',
): Entry => ({
  kind: 'fail',
  tool,
  mode,
});

const toSummary: Entry[] = [
  say('oi'),
  pick('address:0'),
  pick('product:1'),
  pick('qty:1'),
  pick('pay:PIX'),
];

const known = (entries: Entry[]): Sequence => ({ knownCustomer: true, entries });

const lastOrder = {
  productId: 2,
  quantity: 1,
  paymentType: 'PIX',
  address: {
    street: 'Rua das Flores',
    number: '120',
    neighborhood: 'Centro',
    city: 'Teresina',
    state: 'PI',
  },
};

export const JOURNEYS: Journey[] = [
  {
    name: '01-cliente-novo-compra-com-troco',
    sequence: {
      knownCustomer: false,
      entries: [
        say('oi'),
        say('Maria da Silva'),
        say('529.982.247-25'),
        say('64000-000'),
        say('120'),
        pick('address:ok'),
        pick('product:1'),
        pick('qty:2'),
        pick('pay:MONEY'),
        pick('change:yes'),
        say('250'),
        confirm(),
      ],
    },
    sales: ['registered x2'],
  },
  {
    name: '02-cliente-cadastrado-compra-recorrente',
    sequence: known([...toSummary, confirm()]),
    sales: ['registered x1'],
  },
  {
    name: '03-repeticao-de-pedido',
    sequence: known([say('oi'), pick('repeat:yes'), confirm()]),
    tools: () => ({
      customerHistory: async () => ({
        addresses: [lastOrder.address],
        productIds: [2],
        lastOrder,
      }),
    }),
    sales: ['registered x1'],
  },
  {
    name: '04-correcao-de-endereco',
    sequence: known([
      ...toSummary,
      pick('summary:fix'),
      pick('fix:address'),
      pick('address:1'),
      confirm(2),
    ]),
    sales: ['registered x1'],
  },
  {
    name: '05-correcao-de-produto',
    sequence: known([
      ...toSummary,
      pick('summary:fix'),
      pick('fix:product'),
      pick('product:2'),
      pick('qty:1'),
      confirm(2),
    ]),
    sales: ['registered x1'],
  },
  {
    name: '06-correcao-de-quantidade',
    sequence: known([
      ...toSummary,
      pick('summary:fix'),
      pick('fix:quantity'),
      pick('qty:2'),
      confirm(2),
    ]),
    sales: ['registered x2'],
  },
  {
    name: '07-confirmacao-de-revisao-antiga',
    sequence: known([
      ...toSummary,
      pick('summary:fix'),
      pick('fix:address'),
      pick('address:1'),
      confirm(1),
    ]),
    sales: [],
  },
  {
    name: '08-preco-mudou-entre-resumo-e-confirmacao',
    sequence: known([...toSummary, confirm(1), confirm(2)]),
    tools: () => ({
      quote: async (_customer, _product, _payment, quantity, options) => {
        const unitPrice = options?.live ? 125 : 110;
        return { unitPrice, total: unitPrice * quantity };
      },
    }),
    sales: ['registered x1'],
  },
  {
    name: '09-timeout-na-venda',
    sequence: known([...toSummary, fail('createSale', 'uncertain'), confirm()]),
    sales: ['uncertain x1'],
  },
  {
    name: '10-recusa-422',
    sequence: known([...toSummary, fail('createSale', 'rejected'), confirm()]),
    sales: ['rejected x1'],
  },
  {
    name: '11-falha-403-e-nova-tentativa',
    sequence: known([...toSummary, fail('createSale', 'failed'), confirm(), pick('retry:sale')]),
    sales: ['failed x1', 'registered x1'],
  },
  {
    name: '12-confirmacao-repetida-depois-da-venda',
    sequence: known([...toSummary, confirm(), confirm()]),
    sales: ['registered x1'],
  },
  {
    name: '13-cpf-errado-tres-vezes',
    sequence: known([say('oi'), say('11144477735'), say('11144477735'), say('11144477735')]),
    tools: () => {
      let mismatches = 0;
      return {
        verifiedCustomer: async () => null,
        registerCpfMismatch: async () => {
          mismatches += 1;
          return mismatches;
        },
        isBlocked: async () => mismatches >= 3,
      };
    },
    sales: [],
  },
  {
    name: '14-numero-que-mudou-de-dono',
    sequence: known([say('oi'), say('52998224725'), pick('identity:owner-changed')]),
    tools: () => ({ verifiedCustomer: async () => null }),
    sales: [],
  },
  {
    name: '15-emergencia-no-meio-do-pedido',
    sequence: known([say('oi'), pick('address:0'), say('vazamento de gás, socorro')]),
    sales: [],
  },
  {
    name: '16-pedido-de-atendente',
    sequence: known([say('oi'), pick('address:0'), say('atendente')]),
    sales: [],
  },
  {
    name: '17-quantidade-acima-do-limite',
    sequence: known([
      say('oi'),
      pick('address:0'),
      pick('product:1'),
      pick('qty:other'),
      say('11'),
    ]),
    sales: [],
  },
  {
    name: '18-texto-livre-com-ia-indisponivel',
    sequence: known([
      say('oi'),
      { kind: 'fail', tool: 'interpret', mode: 'generic' },
      say('quero 2 botijões no pix'),
      pick('address:0'),
    ]),
    sales: [],
  },
];
