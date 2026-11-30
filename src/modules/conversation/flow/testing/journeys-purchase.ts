import { confirm, type Journey, known, lastOrder, pick, say, toSummary } from './journey-steps';

export const PURCHASE_JOURNEYS: Journey[] = [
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
];
