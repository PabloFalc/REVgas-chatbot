import { z } from 'zod';
import { ViacepError } from '../../core/errors/viacep/viacep.errors';
import { sendWithTimeout } from '../shared/http-outcome';
import type { ViacepAddress, ViacepClient } from './viacep.client';

const responseSchema = z.union([
  z.object({ erro: z.union([z.boolean(), z.string()]) }),
  z.object({
    cep: z.string(),
    logradouro: z.string().default(''),
    bairro: z.string().default(''),
    localidade: z.string(),
    uf: z.string(),
  }),
]);

export type HttpViacepClientOptions = {
  baseUrl: string;
  timeoutMs: number;
  fetch?: typeof fetch;
};

export class HttpViacepClient implements ViacepClient {
  private readonly fetchFn: typeof fetch;

  constructor(private readonly options: HttpViacepClientOptions) {
    this.fetchFn = options.fetch ?? fetch;
  }

  async lookup(cep: string): Promise<ViacepAddress | null> {
    const digits = cep.replace(/\D/g, '');
    if (digits.length !== 8) {
      return null;
    }

    const outcome = await sendWithTimeout(
      this.fetchFn,
      `${this.options.baseUrl}/${digits}/json/`,
      { headers: { accept: 'application/json' } },
      this.options.timeoutMs,
    );
    if (outcome.kind === 'failure') {
      throw new ViacepError('Falha ao consultar o ViaCEP (rede ou timeout)');
    }

    if (outcome.status >= 500) {
      throw new ViacepError(`ViaCEP respondeu ${outcome.status}`, outcome.status);
    }
    if (outcome.status === 400 || outcome.status === 404) {
      return null;
    }
    if (!outcome.ok) {
      throw new ViacepError(`ViaCEP respondeu ${outcome.status}`, outcome.status);
    }
    if (typeof outcome.body === 'string') {
      throw new ViacepError('Resposta do ViaCEP não é JSON', outcome.status);
    }

    const parsed = responseSchema.safeParse(outcome.body);
    if (!parsed.success) {
      throw new ViacepError('Resposta do ViaCEP fora do formato esperado', outcome.status);
    }
    const data = parsed.data;
    if ('erro' in data) {
      return null;
    }

    return {
      postalCode: data.cep.replace(/\D/g, ''),
      street: data.logradouro,
      neighborhood: data.bairro,
      city: data.localidade,
      state: data.uf,
    };
  }
}
