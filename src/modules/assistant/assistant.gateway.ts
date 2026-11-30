import { Inject, Injectable } from '@nestjs/common';
import { LlmError } from '../../core/errors/llm/llm.errors';
import { LLM_CLIENT, type LlmClient } from '../../integrations/llm/llm.client';
import { sanitizeForLlm } from '../../utils/personal-data/pii';
import { buildSystemPrompt, NAME_INSTRUCTIONS } from './assistant.prompts';
import {
  interpretationSchema,
  nameReadingSchema,
  type ParsedInterpretation,
} from './assistant.schemas';
import type {
  Interpretation,
  InterpretationTopic,
  InterpretContext,
  NameReading,
} from './contracts/assistant.types';

const TOPICS_BY_INTENT: Partial<Record<Interpretation['intent'], InterpretationTopic[]>> = {
  question: ['hours', 'payments', 'general', 'invite', 'capabilities'],
  price: ['delivery_fee'],
};

function topicOf(parsed: ParsedInterpretation): InterpretationTopic | undefined {
  const { topic } = parsed;
  if (topic === null) return undefined;
  return TOPICS_BY_INTENT[parsed.intent]?.includes(topic) ? topic : undefined;
}

function presentFields(parsed: ParsedInterpretation): Interpretation {
  const result: Interpretation = { intent: parsed.intent, confidence: parsed.confidence };
  if (parsed.products && parsed.products.length > 0) {
    result.products = parsed.products;
  }
  if (parsed.quantity !== null) {
    result.quantity = parsed.quantity;
  }
  if (parsed.payment) {
    result.payment = parsed.payment;
  }
  const address = parsed.address?.trim();
  if (address) {
    result.address = address;
  }
  if (parsed.newAddress !== null) {
    result.newAddress = parsed.newAddress;
  }
  const topic = topicOf(parsed);
  if (topic) {
    result.topic = topic;
  }
  const unknownProduct = parsed.unknownProduct?.trim();
  if (unknownProduct) {
    result.unknownProduct = unknownProduct;
  }
  return result;
}

@Injectable()
export class AssistantGateway {
  constructor(@Inject(LLM_CLIENT) private readonly llm: LlmClient) {}

  async interpret(text: string, context: InterpretContext): Promise<Interpretation | null> {
    try {
      const { object } = await this.llm.generateObject({
        operation: 'interpret-order',
        schemaName: 'interpretation',
        schema: interpretationSchema,
        temperature: 0,
        messages: [
          { role: 'system', content: buildSystemPrompt(context) },
          { role: 'user', content: sanitizeForLlm(text) },
        ],
      });
      return presentFields(object);
    } catch (error) {
      if (error instanceof LlmError) {
        return null;
      }
      throw error;
    }
  }

  async readName(text: string): Promise<NameReading | null> {
    try {
      const { object } = await this.llm.generateObject({
        operation: 'read-name',
        schemaName: 'name_reading',
        schema: nameReadingSchema,
        temperature: 0,
        messages: [
          { role: 'system', content: NAME_INSTRUCTIONS },
          { role: 'user', content: sanitizeForLlm(text) },
        ],
      });
      const name = object.name?.trim() || null;
      return { name, isPersonName: object.isPersonName };
    } catch (error) {
      if (error instanceof LlmError) {
        return null;
      }
      throw error;
    }
  }
}
