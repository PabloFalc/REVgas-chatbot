import type { FlowTools } from 'src/modules/conversation/flow/flow.types';
import type { Entry, Sequence } from './arbitraries';

export interface Journey {
  name: string;
  sequence: Sequence;
  tools?: () => Partial<FlowTools>;
  sales?: string[];
}

export const say = (text: string): Entry => ({ kind: 'text', text });
export const pick = (id: string): Entry => ({ kind: 'choice', id });
export const confirm = (
  revision = 1,
  cycle: 'current' | 'previous' | 'unknown' = 'current',
): Entry => ({
  kind: 'confirm',
  revision,
  cycle,
});
export const fail = (
  tool: 'createSale',
  mode: 'uncertain' | 'rejected' | 'failed' | 'generic',
): Entry => ({
  kind: 'fail',
  tool,
  mode,
});

export const toSummary: Entry[] = [
  say('oi'),
  pick('address:0'),
  pick('product:1'),
  pick('qty:1'),
  pick('pay:PIX'),
];

export const known = (entries: Entry[]): Sequence => ({ knownCustomer: true, entries });

export const lastOrder = {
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
