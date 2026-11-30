import type {
  IndexedChunk,
  KnowledgeChunkDraft,
} from 'src/modules/knowledge/contracts/knowledge.types';
import { planIngest } from 'src/modules/knowledge/ingestion/ingest-plan';
import { describe, expect, it } from 'vitest';

function draft(key: string, hash: string): KnowledgeChunkDraft {
  return {
    key,
    hash,
    source: 'faq.md',
    title: key,
    content: key,
    searchText: key,
    embeddingText: key,
  };
}

function indexed(key: string, hash: string, model = 'm', dimensions = 4): IndexedChunk {
  return { key, hash, model, dimensions };
}

describe('planIngest', () => {
  it('separa seção nova, alterada, igual e removida', () => {
    const plan = planIngest(
      [draft('a', '1'), draft('b', '2'), draft('c', '3')],
      [indexed('a', '1'), indexed('b', 'velho'), indexed('z', '9')],
      'm',
      4,
    );

    expect(plan.changed.map(chunk => chunk.key)).toEqual(['b', 'c']);
    expect(plan.remove).toEqual(['z']);
    expect(plan.counts).toEqual({ added: 1, updated: 1, unchanged: 1, removed: 1 });
  });

  it('reindexa a seção quando o modelo ou a dimensão mudou', () => {
    const plan = planIngest([draft('a', '1')], [indexed('a', '1', 'outro')], 'm', 4);

    expect(plan.counts).toEqual({ added: 0, updated: 1, unchanged: 0, removed: 0 });
  });
});
