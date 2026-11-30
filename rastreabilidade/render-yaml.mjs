import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const scalar = value => JSON.stringify(value);

const isRecord = item => item !== null && typeof item === 'object' && !Array.isArray(item);

function arrayLines(items, indent) {
  const pad = ' '.repeat(indent);
  const out = [];
  for (const item of items) {
    if (isRecord(item)) {
      const inner = lines(item, indent + 2);
      out.push(`${pad}- ${inner[0].trimStart()}`, ...inner.slice(1));
    } else {
      out.push(`${pad}- ${scalar(item)}`);
    }
  }
  return out;
}

function lines(value, indent) {
  if (Array.isArray(value)) return arrayLines(value, indent);
  const pad = ' '.repeat(indent);
  const out = [];
  for (const [key, item] of Object.entries(value)) {
    if (Array.isArray(item) && item.every(entry => entry === null || typeof entry !== 'object')) {
      out.push(`${pad}${key}: [${item.map(scalar).join(', ')}]`);
    } else if (item !== null && typeof item === 'object') {
      out.push(`${pad}${key}:`, ...lines(item, indent + 2));
    } else {
      out.push(`${pad}${key}: ${scalar(item)}`);
    }
  }
  return out;
}

export function renderYaml(records) {
  const header = [
    '# Gerado de matriz.json por render-yaml.mjs. Não editar à mão.',
    '# Regenerar: node rastreabilidade/render-yaml.mjs',
  ];
  return `${[...header, ...lines(records, 0)].join('\n')}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = fileURLToPath(new URL('.', import.meta.url));
  const records = JSON.parse(readFileSync(`${dir}matriz.json`, 'utf8'));
  writeFileSync(`${dir}matriz.yaml`, renderYaml(records));
}
