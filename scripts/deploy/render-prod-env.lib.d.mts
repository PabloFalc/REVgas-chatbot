export interface TemplateEntry {
  key: string;
  category: string;
  flag: string | undefined;
  value: string;
}
export interface EnvEntry extends TemplateEntry {
  origin: string;
}
export type RandomBytes = (size: number) => { toString(encoding: 'hex'): string };

export function parseAssignments(text: string): Map<string, string>;
export function parseTemplate(text: string): TemplateEntry[];
export function generateValue(flag: string | undefined, random?: RandomBytes): string;
export function parseSets(args: string[]): Map<string, string>;
export function buildEnv(input: {
  template: TemplateEntry[];
  source: Map<string, string>;
  existing?: Map<string, string>;
  sets?: Map<string, string>;
  random?: RandomBytes;
}): { entries: EnvEntry[]; warnings: string[]; missing: string[] };
export function formatEnv(entries: Array<{ key: string; value: string }>): string;
