import { describe, expect, it } from 'vitest';
import { inIndexOrder, normalizeEmbedding } from 'src/integrations/llm/embedding/embedding-vectors';

describe('inIndexOrder', () => {
  it('ordena pelo index devolvido e usa a posição quando o index falta', () => {
    const ordered = inIndexOrder([
      { index: 1, embedding: [2] },
      { index: 0, embedding: [1] },
    ]);
    expect(ordered).toEqual([[1], [2]]);
    expect(inIndexOrder([{ embedding: [7] }, { embedding: [8] }])).toEqual([[7], [8]]);
  });
});

describe('normalizeEmbedding', () => {
  it('corta na dimensão pedida e normaliza para norma 1', () => {
    expect(normalizeEmbedding([3, 4, 9], 2)).toEqual([0.6, 0.8]);
  });

  it('recusa vetor menor que a dimensão ou de norma zero', () => {
    expect(normalizeEmbedding([1], 2)).toBeUndefined();
    expect(normalizeEmbedding([0, 0], 2)).toBeUndefined();
  });
});
