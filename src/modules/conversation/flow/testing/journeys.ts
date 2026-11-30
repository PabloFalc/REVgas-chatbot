import { confirm, fail, type Journey, known, pick, say, toSummary } from './journey-steps';
import { PURCHASE_JOURNEYS } from './journeys-purchase';

export const JOURNEYS: Journey[] = [
  ...PURCHASE_JOURNEYS,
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
