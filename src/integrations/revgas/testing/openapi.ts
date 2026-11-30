import { readFileSync } from 'node:fs';

const indentOf = (line: string): number => line.length - line.trimStart().length;

const SCHEMA_REF = /\$ref: '#\/components\/schemas\/([A-Za-z0-9_]+)'/;
const SCHEMA_HEADER = /^ {4}([A-Za-z0-9_]+):$/;

export class OpenApiSchemas {
  private readonly blocks = new Map<string, string[]>();

  constructor(path: string) {
    const lines = readFileSync(path, 'utf8').split(/\r?\n/);
    const start = lines.indexOf('  schemas:');
    let current: string[] | undefined;
    for (const line of lines.slice(start + 1)) {
      if (line.trim() === '') continue;
      if (indentOf(line) <= 2) break;
      const header = SCHEMA_HEADER.exec(line);
      if (header) {
        current = [];
        this.blocks.set(header[1], current);
      } else {
        current?.push(line);
      }
    }
  }

  has(name: string): boolean {
    return this.blocks.has(name);
  }

  properties(name: string, seen = new Set<string>()): Set<string> {
    const found = new Set<string>();
    const lines = this.blocks.get(name);
    if (!lines || seen.has(name)) return found;
    seen.add(name);

    let itemIsObject = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const indent = indentOf(line);
      if (indent === 8 && line.trimStart().startsWith('- ')) {
        for (const property of this.referencedProperties(line, seen)) found.add(property);
        itemIsObject = line.trim() === '- type: object';
        continue;
      }
      if (indent < 8) itemIsObject = false;
      if (!isPropertiesHeader(line, indent, itemIsObject)) continue;
      for (const key of keysUnder(lines, i, indent)) found.add(key);
    }
    return found;
  }

  private referencedProperties(line: string, seen: Set<string>): Set<string> {
    const ref = SCHEMA_REF.exec(line);
    return ref ? this.properties(ref[1], seen) : new Set();
  }
}

function isPropertiesHeader(line: string, indent: number, itemIsObject: boolean): boolean {
  if (line.trim() !== 'properties:') return false;
  return indent === 6 || (indent === 10 && itemIsObject);
}

function keysUnder(lines: string[], header: number, indent: number): string[] {
  const keys: string[] = [];
  for (let j = header + 1; j < lines.length && indentOf(lines[j]) > indent; j++) {
    if (indentOf(lines[j]) !== indent + 2) continue;
    const key = /^\s+([A-Za-z0-9_]+):/.exec(lines[j]);
    if (key) keys.push(key[1]);
  }
  return keys;
}
