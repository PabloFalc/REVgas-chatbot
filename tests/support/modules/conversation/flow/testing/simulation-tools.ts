import type { FlowTools } from 'src/modules/conversation/flow/flow.types';
import { FAILABLE_TOOLS, type FailableTool } from './arbitraries';
import { createFakeTools } from './fake-tools';
import { type Failures, failureError } from './simulated-failures';
import type { SaleCall } from './simulated-sales';

export const AI_TOOLS = ['interpret', 'readName', 'answerQuestion', 'addressFromText'] as const;

export interface AiCall {
  tool: (typeof AI_TOOLS)[number];
  args: unknown[];
}

export interface TurnRecord {
  saleCalls: SaleCall[];
  aiCalls: AiCall[];
  handoffReasons: string[];
}

const SALE_OWNED: readonly FailableTool[] = [
  'createSale',
  'saleAttemptStatus',
  'findRecentSale',
  'requestHandoff',
];

function failOrRecord(tools: FlowTools, failures: Failures, record: TurnRecord): void {
  for (const name of FAILABLE_TOOLS) {
    if (SALE_OWNED.includes(name)) continue;
    const original = tools[name] as (...args: unknown[]) => Promise<unknown>;
    (tools as unknown as Record<string, unknown>)[name] = async (...args: unknown[]) => {
      const failure = failures.take(name);
      if (failure) throw failureError(name, failure);
      if ((AI_TOOLS as readonly string[]).includes(name)) {
        record.aiCalls.push({ tool: name as AiCall['tool'], args });
      }
      return original.apply(tools, args);
    };
  }
}

export function buildTurnTools(
  overrides: Partial<FlowTools>,
  failures: Failures,
  record: TurnRecord,
): FlowTools {
  const tools: FlowTools = createFakeTools({
    ...overrides,
    findRecentSale: async () => {
      const failure = failures.take('findRecentSale');
      if (failure) throw failureError('findRecentSale', failure);
      return null;
    },
    requestHandoff: async request => {
      const failure = failures.take('requestHandoff');
      if (failure) throw failureError('requestHandoff', failure);
      record.handoffReasons.push(request.reason);
      return { status: 'queued', open: true, nextOpening: null };
    },
  });
  failOrRecord(tools, failures, record);
  return tools;
}
