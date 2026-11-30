import { ViacepError } from '../../core/errors/viacep/viacep.errors';
import { FailureQueue } from '../testing/failure-queue';
import type { ViacepAddress, ViacepClient } from './viacep.client';

export type ViacepFailureKind =
  | 'timeout'
  | 'network'
  | 'rate_limited'
  | 'server_error'
  | 'no_data'
  | 'invalid_schema'
  | 'invalid_json';

function failureFor(kind: Exclude<ViacepFailureKind, 'no_data'>): ViacepError {
  switch (kind) {
    case 'timeout':
    case 'network':
      return new ViacepError('Falha ao consultar o ViaCEP (rede ou timeout)');
    case 'rate_limited':
      return new ViacepError('ViaCEP respondeu 429', 429);
    case 'server_error':
      return new ViacepError('ViaCEP respondeu 503', 503);
    case 'invalid_schema':
      return new ViacepError('Resposta do ViaCEP fora do formato esperado', 200);
    case 'invalid_json':
      return new ViacepError('Resposta do ViaCEP não é JSON', 200);
  }
}

export class FakeViacepClient implements ViacepClient {
  private readonly addresses = new Map<string, ViacepAddress>();
  private readonly failures = new FailureQueue<ViacepFailureKind>();

  set(cep: string, address: ViacepAddress): void {
    this.addresses.set(cep.replace(/\D/g, ''), address);
  }

  failNext(kind: ViacepFailureKind = 'server_error', times = 1): void {
    this.failures.failNext(kind, times);
  }

  clearFailures(): void {
    this.failures.clearFailures();
  }

  async lookup(cep: string): Promise<ViacepAddress | null> {
    const kind = this.failures.take();
    if (kind === 'no_data') {
      return null;
    }
    if (kind) {
      throw failureFor(kind);
    }
    return this.addresses.get(cep.replace(/\D/g, '')) ?? null;
  }
}
