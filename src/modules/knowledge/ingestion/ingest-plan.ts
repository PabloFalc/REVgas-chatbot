import type { IndexedChunk, KnowledgeChunkDraft } from '../contracts/knowledge.types';

export interface IngestCounts {
  added: number;
  updated: number;
  unchanged: number;
  removed: number;
}

export interface IngestPlan {
  changed: KnowledgeChunkDraft[];
  remove: string[];
  counts: IngestCounts;
}

export function planIngest(
  chunks: KnowledgeChunkDraft[],
  indexed: IndexedChunk[],
  model: string,
  dimensions: number,
): IngestPlan {
  const indexedByKey = new Map(indexed.map(item => [item.key, item]));

  const changed = chunks.filter(chunk => {
    const current = indexedByKey.get(chunk.key);
    return !(
      current &&
      current.hash === chunk.hash &&
      current.model === model &&
      current.dimensions === dimensions
    );
  });
  const currentKeys = new Set(chunks.map(chunk => chunk.key));
  const remove = indexed.filter(item => !currentKeys.has(item.key)).map(item => item.key);

  return {
    changed,
    remove,
    counts: {
      added: changed.filter(chunk => !indexedByKey.has(chunk.key)).length,
      updated: changed.filter(chunk => indexedByKey.has(chunk.key)).length,
      unchanged: chunks.length - changed.length,
      removed: remove.length,
    },
  };
}
