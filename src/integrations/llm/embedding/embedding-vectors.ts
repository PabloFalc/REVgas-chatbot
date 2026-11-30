export type IndexedEmbedding = { index?: number; embedding: number[] };

export function inIndexOrder(items: IndexedEmbedding[]): number[][] {
  return items
    .map((item, position) => ({ index: item.index ?? position, embedding: item.embedding }))
    .sort((a, b) => a.index - b.index)
    .map(item => item.embedding);
}

export function normalizeEmbedding(embedding: number[], dimensions: number): number[] | undefined {
  if (embedding.length < dimensions) {
    return undefined;
  }
  const cut = embedding.length > dimensions ? embedding.slice(0, dimensions) : embedding;
  const norm = Math.sqrt(cut.reduce((sum, x) => sum + x * x, 0));
  if (!Number.isFinite(norm) || norm === 0) {
    return undefined;
  }
  return cut.map(x => x / norm);
}
