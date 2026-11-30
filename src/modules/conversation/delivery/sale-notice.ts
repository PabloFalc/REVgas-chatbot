import type { PinoLogger } from 'nestjs-pino';
import type { HandoffService } from 'src/modules/handoff/handoff.service';
import type { Reply, SaleNotice } from '../contracts/conversation.types';
import { errorInfo } from '../error-info';
import type { ConversationRepository } from '../state/conversation.repository';

export type ConversationRoute = Awaited<ReturnType<HandoffService['routeFor']>>;

type KeepDeps = { conversations: ConversationRepository; logger: PinoLogger };

type SettleDeps = KeepDeps & {
  handoff: HandoffService;
  send: (to: string, replies: Reply[], log: object) => Promise<boolean>;
};

export async function keepSaleNotice(
  deps: KeepDeps,
  phone: string,
  notice: SaleNotice,
  log: object,
): Promise<void> {
  try {
    await deps.conversations.saveSaleNotice(phone, notice);
    deps.logger.info(
      { ...log, saleId: notice.saleId },
      'Aviso da venda guardado para a próxima mensagem',
    );
  } catch (error) {
    deps.logger.error(
      { ...log, saleId: notice.saleId, error: errorInfo(error) },
      'Falha ao guardar o aviso da venda',
    );
  }
}

async function loadNotice(deps: KeepDeps, phone: string, log: object): Promise<SaleNotice | null> {
  try {
    return await deps.conversations.loadSaleNotice(phone);
  } catch (error) {
    deps.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao ler o aviso de venda pendente');
    return null;
  }
}

type DeliverNoticeInput = {
  deps: SettleDeps;
  phone: string;
  notice: SaleNotice;
  route: ConversationRoute;
  log: object;
};

async function deliverNotice({
  deps,
  phone,
  notice,
  route,
  log,
}: DeliverNoticeInput): Promise<boolean> {
  if (route === 'agent') return deps.handoff.notePendingSale(phone, notice.saleId);
  return deps.send(phone, notice.replies, log);
}

type ClearNoticeInput = {
  deps: KeepDeps;
  phone: string;
  notice: SaleNotice;
  route: ConversationRoute;
  log: object;
};

async function clearNotice({ deps, phone, notice, route, log }: ClearNoticeInput): Promise<void> {
  try {
    await deps.conversations.clearSaleNotice(phone);
    deps.logger.info({ ...log, saleId: notice.saleId, route }, 'Aviso de venda pendente resolvido');
  } catch (error) {
    deps.logger.warn(
      { ...log, saleId: notice.saleId, error: errorInfo(error) },
      'Falha ao apagar o aviso de venda pendente',
    );
  }
}

export async function settleSaleNotice(
  deps: SettleDeps,
  phone: string,
  route: ConversationRoute,
  log: object,
): Promise<Reply[]> {
  const notice = await loadNotice(deps, phone, log);
  if (notice === null) return [];
  if (!(await deliverNotice({ deps, phone, notice, route, log }))) return [];
  await clearNotice({ deps, phone, notice, route, log });
  return route === 'agent' ? [] : notice.replies;
}
