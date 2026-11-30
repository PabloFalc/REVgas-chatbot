import type { Reply } from 'src/modules/conversation/contracts/conversation.types';
import { runFlow } from 'src/modules/conversation/flow/flow';
import type { FlowInput } from 'src/modules/conversation/flow/flow.types';
import { describe, expect, it } from 'vitest';
import {
  createFakeTools,
  FAKE_PHONE,
} from '../../../../support/modules/conversation/flow/testing/fake-tools';

const say = (body: string): FlowInput => ({
  phone: FAKE_PHONE,
  content: { type: 'text', text: body },
});

const bodyOf = (reply: Reply): string => (reply.type === 'text' ? reply.text : reply.body);

describe('QE-003: aviso de MVP com o sistema real ligado', () => {
  it('QE-003 caracteriza o texto do aviso quando MVP_NOTICE está ligado e a venda é registrada no ERP', async () => {
    const tools = createFakeTools({ demo: false, mvpNotice: true });

    const first = await runFlow(null, say('oi'), tools);

    const texts = first.replies.map(bodyOf).join('\n');
    expect(texts).toContain(
      'Este é um ambiente de testes do MVP da RevGás. O pedido fica registrado no sistema da RevGás para validação, mas nenhuma entrega será feita e nada será cobrado.',
    );
  });
});
