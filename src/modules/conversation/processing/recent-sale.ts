import type { PinoLogger } from 'nestjs-pino';
import type { IncomingMessage } from '../contracts/conversation.types';
import { errorInfo } from '../error-info';
import { isAcknowledgement } from '../flow/global-commands/closing';
import { isStepChoice } from '../flow/understanding/input';
import type { ConversationRepository } from '../state/conversation.repository';

type Deps = { conversations: ConversationRepository; logger: PinoLogger };

export async function isAckAfterSale(
  deps: Deps,
  incoming: IncomingMessage,
  log: object,
): Promise<boolean> {
  if (!isAcknowledgement(incoming.content)) return false;
  try {
    const recent = await deps.conversations.hasRecentSale(incoming.from);
    if (recent) deps.logger.info(log, 'Aceno logo depois da venda; pedido não aberto');
    return recent;
  } catch (error) {
    deps.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao ler a venda recente');
    return false;
  }
}

export async function isExpiredChoice(
  deps: Deps,
  incoming: IncomingMessage,
  log: object,
): Promise<boolean> {
  const { content } = incoming;
  if (content.type !== 'choice' || !isStepChoice(content.id)) return false;
  try {
    return !(await deps.conversations.hasRecentSale(incoming.from));
  } catch (error) {
    deps.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao ler a venda recente');
    return false;
  }
}

export async function markRecentSale(deps: Deps, phone: string, log: object): Promise<void> {
  try {
    await deps.conversations.markRecentSale(phone);
  } catch (error) {
    deps.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao marcar a venda recente');
  }
}
