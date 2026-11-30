import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { RevgasCustomerSchema } from 'src/integrations/revgas/customers/customers.schemas';
import { RevgasDealSchema } from 'src/integrations/revgas/deals/deals.schemas';
import { RevgasEstablishmentSchema } from 'src/integrations/revgas/establishments/establishments.schemas';
import { FakeRevgasClient } from 'src/integrations/revgas/fake-revgas.client';
import { RevgasPaymentTypeSchema } from 'src/integrations/revgas/payment-types/payment-types.schemas';
import { RevgasProductSchema } from 'src/integrations/revgas/products/products.schemas';
import { RevgasSaleSchema } from 'src/integrations/revgas/sales/sales.schemas';
import { pageSchema } from 'src/integrations/revgas/shared/pagination';
import { beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { OpenApiSchemas } from '../../../support/integrations/revgas/testing/openapi';

const OPENAPI_PATH = resolve(__dirname, '../../../../docs/project/private/revgas-openapi.yaml');

const saleInput = {
  location: 'Rua Exemplo',
  number: '10',
  neighborhood: 'Centro',
  city: 'Teresina',
  state_federation: 'PI',
  option: 'NORMAL' as const,
  products: [{ product_id: 1, quantity: 1, value: 100 }],
  payments: [{ payment_type: 'PIX', value: 100 }],
};

describe('fakes contra os schemas Zod do cliente real', () => {
  it('toda resposta dos fakes passa pelo schema do cliente real', async () => {
    const client = new FakeRevgasClient();
    const customer = await client.customers.create({ name: 'Maria', phones: ['5586988887777'] });
    const updated = await client.customers.update(customer.id, { name: 'Maria S' });

    for (const item of [
      customer,
      updated,
      await client.customers.get(customer.id),
      ...(await client.customers.findByPhone('5586988887777')),
    ]) {
      expect(() => RevgasCustomerSchema.parse(item)).not.toThrow();
    }

    const pages: Array<[z.ZodType, unknown]> = [
      [pageSchema(RevgasProductSchema), await client.products.list()],
      [pageSchema(RevgasDealSchema), await client.deals.list()],
      [pageSchema(RevgasEstablishmentSchema), await client.establishments.list()],
      [pageSchema(RevgasSaleSchema), await client.sales.list()],
    ];
    for (const [schema, page] of pages) {
      expect(() => schema.parse(page)).not.toThrow();
    }
    for (const deal of await client.deals.listAll()) {
      expect(() => RevgasDealSchema.parse(deal)).not.toThrow();
    }
    for (const payment of await client.paymentTypes.list()) {
      expect(() => RevgasPaymentTypeSchema.parse(payment)).not.toThrow();
    }
  });

  it.each([
    ['com timestamps', {}],
    ['sem timestamps', { withoutTimestamps: true }],
  ])('vendas %s passam pelo schema do cliente real', async (_name, options) => {
    const client = new FakeRevgasClient(options);
    const created = await client.sales.create(saleInput);
    const other = await client.sales.create(saleInput);
    const cancelled = await client.sales.cancel(other.id);
    const page = await client.sales.list();

    for (const sale of [created, cancelled, await client.sales.get(created.id), ...page.data]) {
      expect(() => RevgasSaleSchema.parse(sale)).not.toThrow();
    }
    expect(() => pageSchema(RevgasSaleSchema).parse(page)).not.toThrow();
  });

  it('o schema de página aceita a resposta sem data quando não há resultado', () => {
    const empty = pageSchema(RevgasSaleSchema).parse({
      pagination: { page: 1, count: 0, total_count: 0 },
    });
    expect(empty.data).toEqual([]);
  });
});

describe.skipIf(!existsSync(OPENAPI_PATH))('schemas Zod contra o OpenAPI', () => {
  let openapi: OpenApiSchemas;
  beforeAll(() => {
    openapi = new OpenApiSchemas(OPENAPI_PATH);
  });

  const requiredKeys = (schema: z.ZodObject): string[] =>
    Object.entries(schema.shape)
      .filter(([, field]) => !(field as z.ZodType).isOptional())
      .map(([key]) => key);

  const CASES: Array<[z.ZodObject, string]> = [
    [RevgasSaleSchema, 'Sale'],
    [RevgasCustomerSchema, 'Customer'],
    [RevgasProductSchema, 'OriginalProduct_2'],
    [RevgasDealSchema, 'Deal_2'],
    [RevgasPaymentTypeSchema, 'PaymentTypeEstablishment'],
    [RevgasEstablishmentSchema, 'Establishment'],
  ];

  it.each(CASES)('campos obrigatórios dos schemas existem no OpenAPI (%#)', (schema, component) => {
    expect(openapi.has(component), component).toBe(true);
    const properties = openapi.properties(component);
    const missing = requiredKeys(schema).filter(key => !properties.has(key));
    expect(missing, component).toEqual([]);
  });

  it('o extrator lê propriedades diretas e as herdadas por allOf', () => {
    expect([...openapi.properties('Sale')]).toEqual(
      expect.arrayContaining(['id', 'status', 'products', 'payments', 'competence']),
    );
    expect([...openapi.properties('Customer')]).toContain('id');
  });
});
