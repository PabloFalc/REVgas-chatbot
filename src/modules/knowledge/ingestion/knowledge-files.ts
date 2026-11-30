import { readdir, readFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { KnowledgeIngestError } from 'src/core/errors/knowledge.errors';
import type { KnowledgeDocument } from '../contracts/knowledge.types';

export async function loadKnowledgeDocuments(dir: string): Promise<KnowledgeDocument[]> {
  let entries: string[];
  try {
    entries = await readdir(dir, { recursive: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new KnowledgeIngestError(`Pasta da base não encontrada: ${dir}`);
    }
    throw error;
  }

  const sources = entries
    .filter(entry => entry.toLowerCase().endsWith('.md'))
    .map(entry => entry.split(sep).join('/'))
    .sort();

  return Promise.all(
    sources.map(async source => ({
      source,
      markdown: await readFile(join(dir, source), 'utf8'),
    })),
  );
}
