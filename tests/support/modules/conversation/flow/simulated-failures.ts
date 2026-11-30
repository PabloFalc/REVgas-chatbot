import {
  RevgasUnauthorizedError,
  RevgasUnknownOutcomeError,
} from 'src/core/errors/revgas/revgas.errors';
import { SaleAttemptStoreError, SaleRejectedError } from 'src/modules/order/contracts/order.types';
import type { FailableTool, FailureMode } from './arbitraries';

export function failureError(tool: FailableTool, mode: FailureMode): Error {
  if (tool === 'createSale' && mode === 'uncertain') {
    return new RevgasUnknownOutcomeError('timeout simulado', 'timeout');
  }
  if (tool === 'createSale' && mode === 'rejected') return new SaleRejectedError('recusada');
  if (tool === 'createSale' && mode === 'failed') {
    return new RevgasUnauthorizedError('não autorizado');
  }
  if (tool === 'createSale' && mode === 'store') {
    return new SaleAttemptStoreError('banco indisponível');
  }
  return new Error(`falha simulada em ${tool}`);
}

export interface Failures {
  arm: (tool: FailableTool, mode: FailureMode) => void;
  take: (tool: FailableTool) => FailureMode | null;
}

export function createFailures(): Failures {
  const armed = new Map<FailableTool, FailureMode[]>();
  return {
    arm: (tool, mode) => {
      armed.set(tool, [...(armed.get(tool) ?? []), mode]);
    },
    take: tool => armed.get(tool)?.shift() ?? null,
  };
}
