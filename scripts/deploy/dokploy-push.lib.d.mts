export function normalizeApiBase(url: string): string;
export function assertSecureUrl(url: string): void;
export function confirmTarget(input: {
  status: number;
  body: unknown;
  expectedName: string;
}): string | undefined;
export function referencedVars(compose: string): Set<string>;
export function filterEnv(
  envText: string,
  allowed: Set<string>,
): { env: string; dropped: string[] };
export function buildBody(input: { composeId: string; composeFile: string; env: string }): {
  composeId: string;
  composeFile: string;
  env: string;
  sourceType: 'raw';
};
