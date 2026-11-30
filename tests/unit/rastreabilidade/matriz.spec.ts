import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderYaml } from '../../../rastreabilidade/render-yaml.mjs';

const ROOT = resolve(__dirname, '..', '..', '..');
const STATUSES = [
  'pending_verification',
  'verified_automated',
  'verified_mock_integration',
  'verified_erp_real',
  'gap',
];
const SYNC_HINT =
  'Linha defasada: rode pnpm matriz:sync (ou corrija a matriz à mão se o texto mudou).';
const TEST_LINE = /\b(?:it|test)(?:\.fails|\.each)?\(/;

type Record50 = {
  gate: string[];
  implementation: { module: string; line: number; symbol: string }[];
  verification: { type: string; file: string; line: number; text: string; journey?: string }[];
  evidence: {
    status: string;
    verified_at: string | null;
    verified_by: string | null;
    commit: string | null;
    source: string | null;
  };
  notes?: string;
};

const matriz: Record50[] = JSON.parse(
  readFileSync(resolve(ROOT, 'rastreabilidade/matriz.json'), 'utf8'),
);
const idOf = (record: Record50) => record.gate[0];
const linesOf = (file: string) => readFileSync(resolve(ROOT, file), 'utf8').split('\n');

describe('matriz de rastreabilidade dos cenários de regressão', () => {
  it('tem exatamente CRG-01 a CRG-50, sem repetir id', () => {
    const expected = Array.from(
      { length: 50 },
      (_, index) => `CRG-${String(index + 1).padStart(2, '0')}`,
    );
    expect(matriz.map(idOf).sort()).toEqual(expected);
  });

  it('só usa status do conjunto permitido', () => {
    const invalid = matriz.filter(record => !STATUSES.includes(record.evidence.status)).map(idOf);
    expect(invalid).toEqual([]);
  });

  it('nenhum verified_* sem source, data, autor e commit', () => {
    const incomplete = matriz
      .filter(record => record.evidence.status.startsWith('verified_'))
      .filter(
        ({ evidence }) =>
          !evidence.source || !evidence.verified_at || !evidence.verified_by || !evidence.commit,
      )
      .map(idOf);
    expect(incomplete).toEqual([]);
  });

  it('pending_verification exige teste citado, e gap exige nota dizendo o que falta', () => {
    const noTest = matriz
      .filter(record => record.evidence.status === 'pending_verification')
      .filter(record => record.verification.length === 0)
      .map(idOf);
    const gapWithoutNote = matriz
      .filter(record => record.evidence.status === 'gap')
      .filter(record => !record.notes)
      .map(idOf);
    expect({ noTest, gapWithoutNote }).toEqual({ noTest: [], gapWithoutNote: [] });
  });

  it('toda implementação citada existe e a linha ainda tem o símbolo', () => {
    const stale: string[] = [];
    for (const record of matriz) {
      expect(record.implementation.length, idOf(record)).toBeGreaterThan(0);
      for (const { module, line, symbol } of record.implementation) {
        const text = existsSync(resolve(ROOT, module)) ? linesOf(module)[line - 1] : undefined;
        if (text?.trim() !== symbol) stale.push(`${idOf(record)} ${module}:${line}`);
      }
    }
    expect(stale, SYNC_HINT).toEqual([]);
  });

  it('todo teste citado existe e a linha é de it(, it.each(, it.fails( ou test(', () => {
    const stale: string[] = [];
    for (const record of matriz) {
      for (const { file, line, text: expectedText } of record.verification) {
        const text = existsSync(resolve(ROOT, file)) ? linesOf(file)[line - 1] : undefined;
        if (text === undefined || !TEST_LINE.test(text) || text.trim() !== expectedText)
          stale.push(`${idOf(record)} ${file}:${line}`);
      }
    }
    expect(stale, SYNC_HINT).toEqual([]);
  });

  it('toda jornada golden citada tem o arquivo de transcrição', () => {
    const missing = matriz.flatMap(record =>
      record.verification
        .filter(item => item.journey !== undefined)
        .filter(
          item =>
            !existsSync(
              resolve(
                ROOT,
                'tests/unit/modules/conversation/flow/__golden__',
                `${item.journey}.txt`,
              ),
            ),
        )
        .map(item => `${idOf(record)} ${item.journey}`),
    );
    expect(missing).toEqual([]);
  });

  it('matriz.yaml é a renderização atual de matriz.json', () => {
    const yaml = readFileSync(resolve(ROOT, 'rastreabilidade/matriz.yaml'), 'utf8');
    expect(yaml).toBe(renderYaml(matriz));
  });
});
