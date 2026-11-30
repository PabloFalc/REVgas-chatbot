import type { AskFn, FlowTools, HandleFn, Step, StepResult } from '../../flow.types';
import { msg } from '../../messages/messages';
import { buttons, text } from '../../messages/replies';
import { freeText } from '../../understanding/free-text';
import { choiceOf, textOf } from '../../understanding/input';
import { matchOption } from '../../understanding/options/option-match';
import { yesNo } from '../../understanding/options/typed-answers';
import { confirmedRevision, confirmId, cycleTag } from './confirmation-revision';
import { chooseCorrection, handleChooseCorrection } from './corrections';
import { confirmWithFreshQuote } from './fresh-quote';
import { saleFailed } from './sale-outcomes';
import { creatingSale, handleCreatingSale, handleSaleFailed } from './sale-recovery';

const FIX_LABELS = ['corrigir', 'mudar', 'alterar', 'trocar', 'errado', 'editar', 'corrige'];
const CONFIRM_LABELS = ['confirmar', 'confirma', 'confirmo', 'fechar pedido', 'finalizar'];

const summary: AskFn = async (state, tools) => {
  const revision = state.revision ?? 1;
  return {
    state: { ...state, step: 'summary', revision },
    replies: [
      buttons(msg.summary(state), [
        { id: confirmId(revision, cycleTag(state, tools)), title: msg.confirm },
        { id: 'summary:fix', title: msg.fix },
        { id: 'summary:cancel', title: msg.cancelOrder },
      ]),
    ],
  };
};

export function discardDraft(tools: FlowTools): StepResult {
  tools.track({ name: 'order_cancelled' });
  return { state: null, replies: [text(msg.draftDiscarded)] };
}

function typedSummaryAnswer(raw: string): 'confirm' | 'fix' | null {
  const answer = yesNo(raw);
  if (answer === 'yes') return 'confirm';
  if (answer === 'no') return 'fix';
  const found = matchOption(raw, [
    { id: 'confirm', labels: CONFIRM_LABELS, ordinal: false },
    { id: 'fix', labels: FIX_LABELS, ordinal: false },
  ]);
  return found.kind === 'match' ? (found.id as 'confirm' | 'fix') : null;
}

const handleSummary: HandleFn = async (state, input, tools) => {
  const choice = choiceOf(input, 'summary');
  if (choice?.startsWith('confirm')) {
    const confirmed = confirmedRevision(choice, cycleTag(state, tools));
    if (state.revision !== undefined && confirmed === state.revision) {
      return confirmWithFreshQuote(state, tools);
    }
    tools.track({ name: 'summary_confirmation_rejected', reason: 'stale_revision' });
    const current = await summary(state, tools);
    return { ...current, replies: [text(msg.staleConfirmation), ...current.replies] };
  }
  if (choice === 'fix') return chooseCorrection(state, tools);
  if (choice === 'cancel') return discardDraft(tools);
  const raw = textOf(input);
  if (raw === null) return summary(state, tools);
  const typed = typedSummaryAnswer(raw);
  if (typed === 'confirm') return confirmWithFreshQuote(state, tools);
  if (typed === 'fix') return chooseCorrection(state, tools);
  return freeText(state, raw, tools);
};

export const asks: Partial<Record<Step, AskFn>> = {
  summary,
  chooseCorrection,
  creatingSale,
  saleFailed,
};

export const handlers: Partial<Record<Step, HandleFn>> = {
  summary: handleSummary,
  chooseCorrection: handleChooseCorrection,
  creatingSale: handleCreatingSale,
  saleFailed: handleSaleFailed,
};
