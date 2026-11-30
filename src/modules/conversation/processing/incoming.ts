import type { InboundMessageEvent } from 'src/integrations/whatsapp/webhook/webhook.schemas';
import type { DeskInbound } from 'src/modules/handoff/contracts/handoff.types';
import type { IncomingContent, IncomingMessage } from '../contracts/conversation.types';

export function toIncoming(event: InboundMessageEvent): IncomingMessage {
  const { content } = event;
  return {
    id: event.id,
    from: event.from,
    name: event.name,
    content:
      content.type === 'text'
        ? { type: 'text', text: content.text }
        : content.type === 'reply'
          ? { type: 'choice', id: content.replyId, title: content.title }
          : { type: 'unsupported', originalType: content.originalType },
  };
}

export function toDeskInbound(content: IncomingContent): DeskInbound {
  if (content.type === 'text') return { type: 'text', text: content.text };
  if (content.type === 'choice') return { type: 'choice', title: content.title ?? content.id };
  return { type: 'unsupported', originalType: content.originalType };
}
