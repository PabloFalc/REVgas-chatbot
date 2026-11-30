import { randomUUID } from 'node:crypto';
import type { PinoLogger } from 'nestjs-pino';
import { errorName } from 'src/utils/error-name';
import { maskPhone } from 'src/utils/personal-data/mask';
import type { IncomingMessage, Reply } from '../contracts/conversation.types';
import { errorInfo } from '../error-info';
import { runFlow } from '../flow/flow';
import type { OrderState, StepResult, ToolError } from '../flow/flow.types';
import { msg } from '../flow/messages/messages';
import { text } from '../flow/messages/replies';
import { QUESTION_NUDGE_AFTER_MS, REMINDER_AFTER_MS } from '../flow/routing/reminder';
import type { FlowToolsService } from '../flow-tools/flow-tools';
import type { ConversationRepository } from '../state/conversation.repository';
import { markRecentSale } from './recent-sale';

type Deps = {
  conversations: ConversationRepository;
  flowTools: FlowToolsService;
  logger: PinoLogger;
};

export type Advanced = { replies: Reply[]; result: StepResult; cycleId: string };

type OrderUpdate = {
  deps: Deps;
  phone: string;
  state: OrderState | null;
  now: Date;
  log: object;
};

async function persist({ deps, phone, state, now, log }: OrderUpdate): Promise<boolean> {
  try {
    if (state === null) {
      await deps.conversations.clearOrder(phone);
    } else {
      await deps.conversations.saveOrder(phone, { ...state, lastInboundAt: now.toISOString() });
    }
    return true;
  } catch (error) {
    deps.logger.error(
      { ...log, error: errorInfo(error) },
      'Falha ao gravar o pedido depois do fluxo',
    );
    return false;
  }
}

async function updateReminder({ deps, phone, state, now, log }: OrderUpdate): Promise<void> {
  try {
    if (state === null) {
      await deps.conversations.cancelReminder(phone);
    } else {
      const delay = state.questionModeSince ? QUESTION_NUDGE_AFTER_MS : REMINDER_AFTER_MS;
      await deps.conversations.scheduleReminder(phone, new Date(now.getTime() + delay));
    }
  } catch (error) {
    deps.logger.error({ ...log, error: errorInfo(error) }, 'Falha ao atualizar o lembrete');
  }
}

type RunOrderFlowInput = {
  deps: Deps;
  incoming: IncomingMessage;
  before: OrderState | null;
  cycleId: string;
  log: object;
};

async function runOrderFlow({
  deps,
  incoming,
  before,
  cycleId,
  log,
}: RunOrderFlowInput): Promise<StepResult> {
  const phone = incoming.from;
  const tools = deps.flowTools.forPhone(
    phone,
    state => deps.conversations.saveOrder(phone, { ...state, cycleId }),
    cycleId,
  );
  return runFlow(before, { phone, content: incoming.content }, tools, (error: ToolError) => {
    deps.logger.warn({ ...log, cause: errorName(error.cause) }, 'Falha em ferramenta do fluxo');
  });
}

export async function advanceOrder(
  deps: Deps,
  incoming: IncomingMessage,
  before: OrderState | null,
  log: object,
): Promise<Advanced> {
  const phone = incoming.from;
  const cycleId = before?.cycleId ?? randomUUID();
  const result = await runOrderFlow({
    deps,
    incoming,
    before,
    cycleId,
    log,
  });

  if (result.saleId !== undefined) {
    deps.logger.info(
      {
        component: 'conversation',
        phone: maskPhone(phone),
        messageId: incoming.id,
        saleId: result.saleId,
      },
      'Venda criada',
    );
    await markRecentSale(deps, phone, log);
  }

  if (result.state) result.state = { ...result.state, cycleId };
  const now = new Date();
  const saved = await persist({
    deps,
    phone,
    state: result.state,
    now,
    log,
  });
  await updateReminder({ deps, phone, state: result.state, now, log });

  deps.logger.info(
    {
      ...log,
      input: incoming.content.type,
      stepBefore: before?.step ?? null,
      stepAfter: result.state?.step ?? null,
      replies: result.replies.length,
    },
    'Fluxo de pedido avançou',
  );
  if (!saved && result.saleId === undefined) {
    return { replies: [text(msg.unavailable)], result, cycleId };
  }
  return { replies: result.replies, result, cycleId };
}
