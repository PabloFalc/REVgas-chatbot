import {
  SaleAlreadyRegisteredError,
  type SaleAttemptStatus,
  SaleAttemptStoreError,
  SaleRejectedError,
  SaleUncertainError,
} from 'src/modules/order/contracts/order.types';
import { type FlowTools, type OrderState, type StepResult, ToolError } from '../../flow.types';
import { customerSegmentOf } from '../../identity/customer-segment';
import { msg } from '../../messages/messages';
import { text } from '../../messages/replies';
import { nextStep } from '../../routing/next-step';
import { buildOrder, saleCreated } from './sale-order';
import { saleFailed, saleRejected, saleUncertain } from './sale-outcomes';

export async function readAttempt(
  tools: FlowTools,
): Promise<SaleAttemptStatus | null | 'unreadable'> {
  try {
    return await tools.saleAttemptStatus();
  } catch (error) {
    if (error instanceof ToolError) return 'unreadable';
    throw error;
  }
}

export async function submitSale(state: OrderState, tools: FlowTools): Promise<StepResult> {
  const order = buildOrder(state);
  if (!order) return nextStep(state, tools);
  const attempt: OrderState = {
    ...state,
    step: 'creatingSale',
    saleAttemptAt: state.saleAttemptAt ?? tools.now().toISOString(),
  };
  await tools.checkpoint(attempt);
  try {
    const id = await tools.createSale(order, { segment: customerSegmentOf(state) });
    return { state: null, replies: [saleCreated(id, order.total, tools)], saleId: id };
  } catch (error) {
    if (!(error instanceof ToolError)) throw error;
    const cause = error.cause;
    if (cause instanceof SaleRejectedError) return saleRejected(attempt, tools);
    if (cause instanceof SaleAttemptStoreError) {
      return { state: { ...state, step: 'summary' }, replies: [text(msg.saleStoreUnavailable)] };
    }
    if (cause instanceof SaleAlreadyRegisteredError) {
      return {
        state: null,
        replies: [saleCreated(cause.saleId, order.total, tools)],
        saleId: cause.saleId,
      };
    }
    if (cause instanceof SaleUncertainError) return saleUncertain(attempt, tools);
    if ((await readAttempt(tools)) === 'failed') return saleFailed(attempt, tools);
    return saleUncertain(attempt, tools);
  }
}
