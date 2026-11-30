import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderYaml } from './render-yaml.mjs';

const DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(DIR, '..');

function relocate(item, key, record, lines, report) {
  const file = item.module ?? item.file;
  const id = record.gate[0];
  const wanted = item[key];
  const found = [];
  lines.forEach((text, index) => {
    if (text.trim() === wanted) found.push(index + 1);
  });
  if (found.length === 0) {
    report.errors.push(`${id} ${file}:${item.line} texto não encontrado: ${wanted}`);
    return;
  }
  const nearest = found.reduce((best, line) =>
    Math.abs(line - item.line) < Math.abs(best - item.line) ? line : best,
  );
  if (found.length > 1) {
    report.warnings.push(`${id} ${file}: texto repetido em ${found.join(', ')}, usei ${nearest}`);
  }
  if (nearest !== item.line) {
    report.changes.push(`${id} ${file}: ${item.line} -> ${nearest}`);
    item.line = nearest;
  }
}

export function sync(records, root = ROOT) {
  const report = { changes: [], warnings: [], errors: [] };
  const cache = new Map();
  const linesOf = (record, item, file) => {
    if (!cache.has(file)) {
      const path = resolve(root, file);
      cache.set(file, existsSync(path) ? readFileSync(path, 'utf8').split('\n') : null);
    }
    const lines = cache.get(file);
    if (lines === null) {
      report.errors.push(`${record.gate[0]} ${file}:${item.line} arquivo não existe`);
    }
    return lines;
  };
  for (const record of records) {
    for (const item of record.implementation) {
      const lines = linesOf(record, item, item.module);
      if (lines) relocate(item, 'symbol', record, lines, report);
    }
    for (const item of record.verification) {
      const lines = linesOf(record, item, item.file);
      if (lines) relocate(item, 'text', record, lines, report);
    }
  }
  return report;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const path = resolve(DIR, 'matriz.json');
  const records = JSON.parse(readFileSync(path, 'utf8'));
  const report = sync(records);
  for (const warning of report.warnings) console.warn(`aviso: ${warning}`);
  if (report.errors.length > 0) {
    for (const error of report.errors) console.error(`erro: ${error}`);
    console.error('Nada foi gravado. Corrija a matriz à mão (texto mudou ou arquivo sumiu).');
    process.exit(1);
  }
  writeFileSync(path, `${JSON.stringify(records, null, 2)}\n`);
  writeFileSync(resolve(DIR, 'matriz.yaml'), renderYaml(records));
  console.log(report.changes.length === 0 ? 'Matriz já estava em dia.' : report.changes.join('\n'));
}
