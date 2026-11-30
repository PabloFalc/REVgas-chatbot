import {
  type FlowInput,
  type FlowTools,
  type OrderState,
  type Step,
  type StepResult,
  ToolError,
} from './flow.types';
import { globalCommand } from './global-commands/global-commands';
import { msg } from './messages/messages';
import { text } from './messages/replies';
import { nextStep } from './routing/next-step';
import { withoutQuestionMode } from './routing/repeat-question';
import { handlers, start } from './steps';
import { readFirstMessage } from './understanding/first-message';
import { textOf } from './understanding/input';

export { ToolError };

const ADDRESS_TYPING_STEPS: Step[] = ['askNewAddress', 'askAddressField'];

function wrapTools(tools: FlowTools): FlowTools {
  const wrapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(tools)) {
    if (key === 'now' || key === 'track' || typeof value !== 'function') {
      wrapped[key] = value;
      continue;
    }
    wrapped[key] = async (...args: unknown[]) => {
      try {
        return await value.apply(tools, args);
      } catch (error) {
        throw new ToolError(error);
      }
    };
  }
  return wrapped as unknown as FlowTools;
}

async function route(
  state: OrderState | null,
  input: FlowInput,
  tools: FlowTools,
): Promise<StepResult> {
  const global = await globalCommand(state, input, tools);
  if (global) return global;
  const handle = state ? handlers[state.step] : undefined;
  if (state && handle) {
    const current = ADDRESS_TYPING_STEPS.includes(state.step) ? state : withoutQuestionMode(state);
    return handle(current, input, tools);
  }
  return beginConversation(state ? null : textOf(input), input, tools);
}

async function beginConversation(
  raw: string | null,
  input: FlowInput,
  tools: FlowTools,
): Promise<StepResult> {
  const first = raw === null ? null : await readFirstMessage(raw, tools);
  if (first?.kind === 'routed') return first.result;
  const seed = first?.seed ?? { fields: {}, replies: [] };
  const started = await start(input, tools, seed.fields);
  const [greeting, ...rest] = started.replies;
  const only = started.state?.addresses?.length === 1 ? started.state.addresses[0] : null;
  if (seed.selfAddress && started.state?.step === 'chooseAddress' && only) {
    const advanced = await nextStep({ ...started.state, address: only }, tools);
    const replies = greeting ? [greeting, ...seed.replies, ...advanced.replies] : advanced.replies;
    return { ...advanced, replies };
  }
  const replies = greeting ? [greeting, ...seed.replies, ...rest] : seed.replies;
  return { ...started, replies };
}

async function resetMisunderstood(tools: FlowTools): Promise<void> {
  try {
    await tools.resetMisunderstood();
  } catch (error) {
    if (!(error instanceof ToolError)) throw error;
  }
}

export async function runFlow(
  state: OrderState | null,
  input: FlowInput,
  tools: FlowTools,
  onToolError?: (error: ToolError) => void,
): Promise<StepResult> {
  const safe = wrapTools(tools);
  try {
    const result = await route(state, input, safe);
    const fromCustomer = input.content.type === 'text' || input.content.type === 'choice';
    if (fromCustomer && !result.misunderstood) await resetMisunderstood(safe);
    return result;
  } catch (error) {
    if (error instanceof ToolError) {
      onToolError?.(error);
      return { state: error.state ?? state, replies: [text(msg.unavailable)] };
    }
    throw error;
  }
}
