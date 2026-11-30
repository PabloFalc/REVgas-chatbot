import type { PinoLogger } from 'nestjs-pino';
import { FakeWhatsappClient } from 'src/integrations/whatsapp/fake-whatsapp.client';
import { parseWebhook } from 'src/integrations/whatsapp/webhook/webhook.parser';
import { ConversationService } from 'src/modules/conversation/conversation.service';
import { runFlow } from 'src/modules/conversation/flow/flow';
import type { OrderState } from 'src/modules/conversation/flow/flow.types';
import type { FlowToolsService } from 'src/modules/conversation/flow-tools/flow-tools';
import { MessagingGateway } from 'src/modules/conversation/messaging.gateway';
import type {
  ConversationRepository,
  LockOutcome,
} from 'src/modules/conversation/state/conversation.repository';
import type { DeskMirrorService } from 'src/modules/handoff/desk/desk-mirror.service';
import type { HandoffService } from 'src/modules/handoff/handoff.service';
import type { BotEventsRepository } from 'src/modules/metrics/bot-events.repository';
import { describe, expect, it, vi } from 'vitest';
import { textWebhook } from '../../../support/integrations/whatsapp/testing/webhook.testing';
import { mulberry32 } from '../../../support/modules/conversation/flow/testing/arbitraries';
import { mockOf } from '../../../support/testing/mock-of';

vi.mock('src/modules/conversation/flow/flow', () => ({ runFlow: vi.fn() }));

const SEED = Number(process.env.FLOW_PROPERTY_SEED ?? 20261129);
const RUNS = Number(process.env.FLOW_PROPERTY_RUNS ?? 200);
const PHONE = '5586999991234';

const MESSAGES = [
  'oi',
  'quero 2 botijões',
  'sim',
  'confirmo',
  'pix',
  '12345678909',
  'Rua das Flores 10',
  'cancelar',
  'preciso de ajuda',
  'ok',
];

const SAVED: OrderState = { step: 'summary', customer: { name: 'Maria' }, revision: 3 };

function build(route: 'queued' | 'agent', stored: OrderState | null) {
  const repository = mockOf<ConversationRepository>()({
    claimMessage: vi.fn(async () => true),
    releaseMessage: vi.fn(async () => undefined),
    loadOrder: vi.fn(async () => stored),
    saveOrder: vi.fn(async () => undefined),
    clearOrder: vi.fn(async () => undefined),
    scheduleReminder: vi.fn(async () => undefined),
    cancelReminder: vi.fn(async () => undefined),
    saveSaleNotice: vi.fn(async () => undefined),
    loadSaleNotice: vi.fn(async () => null),
    clearSaleNotice: vi.fn(async () => undefined),
    markRecentSale: vi.fn(async () => undefined),
    hasRecentSale: vi.fn(async () => false),
    claimEmergencyNotice: vi.fn(async () => true),
    releaseEmergencyNotice: vi.fn(async () => undefined),
    withPhoneLock: vi.fn(
      async (_phone: string, work: () => Promise<unknown>): Promise<LockOutcome<never>> => ({
        ran: true,
        value: (await work()) as never,
      }),
    ),
  });
  const flowTools = mockOf<FlowToolsService>()({ forPhone: vi.fn() });
  const handoff = mockOf<HandoffService>()({
    routeFor: vi.fn(async () => route),
    flagEmergency: vi.fn(async () => 'delivered' as const),
    registerQueueReply: vi.fn(async () => 1),
    canLeaveQueue: vi.fn(async () => false),
    leaveQueue: vi.fn(async () => 'kept' as const),
    noteWindowClosedFor: vi.fn(async () => undefined),
    notePendingSale: vi.fn(async () => true),
  });
  const mirror = mockOf<DeskMirrorService>()({
    forwardToAgent: vi.fn(async () => 'delivered' as const),
    recordTurn: vi.fn(async () => undefined),
    mirrorOutgoing: vi.fn(async () => undefined),
  });
  const logger = mockOf<PinoLogger>()({
    setContext: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  });
  const service = new ConversationService(
    repository,
    new MessagingGateway(new FakeWhatsappClient()),
    flowTools,
    handoff,
    mirror,
    logger,
    mockOf<BotEventsRepository>()({ record: vi.fn() }),
  );
  return { service, repository, flowTools };
}

describe('conversa com atendente ou fila (INV-08, CRG-14)', () => {
  it.each(['queued', 'agent'] as const)(
    'rota %s: nenhuma mensagem roda o fluxo, vende ou muda o pedido guardado',
    async route => {
      const rng = mulberry32(SEED);
      for (let run = 0; run < RUNS; run++) {
        const { service, repository, flowTools } = build(route, SAVED);
        const length = 1 + Math.floor(rng() * 4);
        for (let i = 0; i < length; i++) {
          const body = MESSAGES[Math.floor(rng() * MESSAGES.length)];
          await service.handle(parseWebhook(textWebhook(body, `wamid.${run}.${i}`, PHONE)));
        }
        expect(vi.mocked(runFlow)).not.toHaveBeenCalled();
        expect(flowTools.forPhone).not.toHaveBeenCalled();
        expect(repository.saveOrder).not.toHaveBeenCalled();
        expect(repository.clearOrder).not.toHaveBeenCalled();
      }
    },
  );
});
