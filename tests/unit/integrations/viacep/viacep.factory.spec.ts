import { FakeViacepClient } from 'src/integrations/viacep/fake-viacep.client';
import { HttpViacepClient } from 'src/integrations/viacep/http-viacep.client';
import { createViacepClient } from 'src/integrations/viacep/viacep.factory';
import { describe, expect, it } from 'vitest';

const base = { baseUrl: 'https://viacep.com.br/ws', timeoutMs: 5000 };

describe('createViacepClient', () => {
  it('cria o fake', () => {
    expect(createViacepClient({ ...base, mode: 'fake' })).toBeInstanceOf(FakeViacepClient);
  });

  it('cria o cliente real', () => {
    expect(createViacepClient({ ...base, mode: 'live' })).toBeInstanceOf(HttpViacepClient);
  });
});
