import { describe, expect, it } from 'vitest';
import { projectTrace } from '../../../../support/modules/conversation/flow/testing/golden';
import { JOURNEYS } from '../../../../support/modules/conversation/flow/testing/journeys';
import { simulate } from '../../../../support/modules/conversation/flow/testing/simulation';

describe('golden de jornadas do fluxo (G3)', () => {
  it.each(JOURNEYS)('$name', async journey => {
    const trace = await simulate(journey.sequence, { tools: journey.tools?.() });
    const sales = trace.turns.flatMap(turn =>
      turn.saleCalls.map(call => `${call.outcome} x${call.quantity}`),
    );

    expect(trace.turns.every(turn => turn.thrown === undefined)).toBe(true);
    expect(sales).toEqual(journey.sales);
    await expect(projectTrace(journey.name, journey.sequence, trace)).toMatchFileSnapshot(
      `./__golden__/${journey.name}.txt`,
    );
  });
});
