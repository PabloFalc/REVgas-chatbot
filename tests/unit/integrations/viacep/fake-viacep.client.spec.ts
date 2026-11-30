import { ViacepError } from 'src/core/errors/viacep/viacep.errors';
import {
  FakeViacepClient,
  type ViacepFailureKind,
} from 'src/integrations/viacep/fake-viacep.client';
import { HttpViacepClient } from 'src/integrations/viacep/http-viacep.client';
import { describe, expect, it } from 'vitest';

const address = {
  postalCode: '64000000',
  street: 'Rua A',
  neighborhood: 'Centro',
  city: 'Teresina',
  state: 'PI',
};

describe('FakeViacepClient', () => {
  it('devolve o endereço programado, aceitando máscara', async () => {
    const client = new FakeViacepClient();
    client.set('64000-000', address);
    expect(await client.lookup('64000000')).toEqual(address);
    expect(await client.lookup('64000-000')).toEqual(address);
  });

  it('devolve null para CEP desconhecido', async () => {
    expect(await new FakeViacepClient().lookup('11111111')).toBeNull();
  });

  it('failNext faz só a próxima chamada lançar ViacepError', async () => {
    const client = new FakeViacepClient();
    client.set('64000000', address);
    client.failNext();
    await expect(client.lookup('64000000')).rejects.toThrow(ViacepError);
    expect(await client.lookup('64000000')).toEqual(address);
  });
});

describe('FakeViacepClient com falha injetada', () => {
  type Real = { status: number; body: string } | 'network';
  const REAL: Record<Exclude<ViacepFailureKind, 'no_data'>, Real> = {
    timeout: 'network',
    network: 'network',
    rate_limited: { status: 429, body: '{}' },
    server_error: { status: 503, body: '{}' },
    invalid_schema: { status: 200, body: '{"cep":"1"}' },
    invalid_json: { status: 200, body: '<html>' },
  };
  const KINDS = Object.keys(REAL) as Exclude<ViacepFailureKind, 'no_data'>[];

  const catchError = async (work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      return error as ViacepError;
    }
    throw new Error('não falhou');
  };

  const realClient = (kind: Exclude<ViacepFailureKind, 'no_data'>) => {
    const response = REAL[kind];
    const fetchMock = async () => {
      if (response === 'network') throw new TypeError('fetch failed');
      return new Response(response.body, { status: response.status });
    };
    return new HttpViacepClient({
      baseUrl: 'https://viacep.test/ws',
      timeoutMs: 1000,
      fetch: fetchMock as unknown as typeof fetch,
    });
  };

  it.each(KINDS)('%s lança o mesmo erro que o cliente real', async kind => {
    const fake = new FakeViacepClient();
    fake.failNext(kind);

    const thrown = await catchError(() => fake.lookup('64000000'));
    const real = await catchError(() => realClient(kind).lookup('64000000'));

    expect(thrown).toBeInstanceOf(ViacepError);
    expect({ name: thrown.name, status: thrown.status, message: thrown.message }).toEqual({
      name: real.name,
      status: real.status,
      message: real.message,
    });
  });

  it('no_data devolve null como a resposta de CEP inexistente', async () => {
    const client = new FakeViacepClient();
    client.set('64000000', address);
    client.failNext('no_data');

    await expect(client.lookup('64000000')).resolves.toBeNull();
    await expect(client.lookup('64000000')).resolves.toEqual(address);
  });

  it('failNext com times e clearFailures', async () => {
    const client = new FakeViacepClient();
    client.failNext('server_error', 2);
    await expect(client.lookup('64000000')).rejects.toThrow(ViacepError);
    await expect(client.lookup('64000000')).rejects.toThrow(ViacepError);
    await expect(client.lookup('64000000')).resolves.toBeNull();

    client.failNext('network', 3);
    client.clearFailures();
    await expect(client.lookup('64000000')).resolves.toBeNull();
  });
});
