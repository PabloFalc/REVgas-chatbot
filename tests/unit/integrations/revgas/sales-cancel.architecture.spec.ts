import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(__dirname, '../../../../src');
const REVGAS = resolve(SRC, 'integrations/revgas');
const CANCEL_CALL = /\.\s*cancel\s*\(|\[\s*['"]cancel['"]\s*\]/;

function productionFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'testing' ? [] : productionFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') && !path.endsWith('.d.ts')
      ? [path]
      : [];
  });
}

describe('cancelamento de venda (QE-032)', () => {
  it('QE-032 nenhum arquivo de produção fora de integrations/revgas chama cancel', () => {
    const files = productionFiles(SRC);
    const offenders = files
      .filter(file => !file.startsWith(REVGAS + sep))
      .filter(file => CANCEL_CALL.test(readFileSync(file, 'utf8')))
      .map(file => relative(SRC, file));

    expect(files.length).toBeGreaterThan(100);
    expect(offenders).toEqual([]);
  });

  it('QE-032 o detector enxerga a chamada que existe hoje dentro de integrations/revgas', () => {
    const hybrid = readFileSync(join(REVGAS, 'hybrid-revgas.client.ts'), 'utf8');

    expect(CANCEL_CALL.test(hybrid)).toBe(true);
  });
});
