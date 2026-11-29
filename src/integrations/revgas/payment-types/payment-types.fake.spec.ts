import { describe, expect, it } from 'vitest';
import { PaymentTypesFake } from './payment-types.fake';

describe('PaymentTypesFake', () => {
  it('list devolve as formas fixas do simulador', async () => {
    const types = await new PaymentTypesFake().list();
    expect(types.map(type => type.payment_type)).toEqual([
      'MONEY',
      'PIX',
      'CARTAO_DE_CREDITO',
      'CARTAO_DE_DEBITO',
    ]);
  });
});
