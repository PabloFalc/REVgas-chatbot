import type { AskFn, FlowInput, HandleFn } from '../../flow.types';
import { msg } from '../../messages/messages';
import { buttons } from '../../messages/replies';
import { nextStep } from '../../routing/next-step';
import { freeText } from '../../understanding/free-text';
import { choiceOf, textOf } from '../../understanding/input';
import { matchOption } from '../../understanding/options/option-match';
import { nextRevision } from './confirmation-revision';

export const chooseCorrection: AskFn = async state => ({
  state: { ...state, step: 'chooseCorrection' },
  replies: [
    buttons(msg.chooseCorrection, [
      { id: 'fix:product', title: msg.fixProduct },
      { id: 'fix:address', title: msg.fixAddress },
      { id: 'fix:payment', title: msg.fixPayment },
    ]),
  ],
});

function correctionChoice(id: string): FlowInput['content'] {
  return { type: 'choice', id: `fix:${id}`, title: id };
}

export const handleChooseCorrection: HandleFn = async (state, input, tools) => {
  const choice = choiceOf(input, 'fix');
  if (choice === 'product') {
    const { product: _product, quantity: _quantity, quote: _quote, ...rest } = state;
    return nextStep({ ...rest, revision: nextRevision(state) }, tools);
  }
  if (choice === 'quantity') {
    const { quantity: _quantity, quote: _quote, ...rest } = state;
    return nextStep({ ...rest, revision: nextRevision(state) }, tools);
  }
  if (choice === 'address') {
    const { address: _address, ...rest } = state;
    return nextStep({ ...rest, revision: nextRevision(state) }, tools);
  }
  if (choice === 'payment') {
    const { payment: _payment, quote: _quote, changeFor: _changeFor, ...rest } = state;
    return nextStep({ ...rest, revision: nextRevision(state) }, tools);
  }
  const raw = textOf(input);
  if (raw === null) return chooseCorrection(state, tools);
  const typed = matchOption(raw, [
    { id: 'product', labels: [msg.fixProduct] },
    { id: 'address', labels: [msg.fixAddress, 'entrega'] },
    { id: 'payment', labels: [msg.fixPayment, 'forma de pagamento', 'pagar'] },
    { id: 'quantity', labels: ['quantidade', 'quantos'] },
  ]);
  if (typed.kind === 'match') {
    return handleChooseCorrection(state, { ...input, content: correctionChoice(typed.id) }, tools);
  }
  return freeText(state, raw, tools);
};
