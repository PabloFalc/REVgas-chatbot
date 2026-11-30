import { maskPhone, maskPiiInText } from 'src/utils/personal-data/mask';

const SECRET_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  'authorization',
  '*.authorization',
  '*.cookie',
  'password',
  '*.password',
  'token',
  '*.token',
  'accessToken',
  '*.accessToken',
  'refreshToken',
  '*.refreshToken',
  'secret',
  '*.secret',
  'cpf',
  '*.cpf',
];

const PHONE_FIELDS = ['phone', 'from', 'to'];
const PII_FIELDS = ['email', 'address', 'street'];

const PII_REDACT_PATHS = [...PHONE_FIELDS, ...PII_FIELDS].flatMap(field => [field, `*.${field}`]);

export const REDACT_PATHS = [...SECRET_REDACT_PATHS, ...PII_REDACT_PATHS];

const REDACTED = '[REDACTED]';
const TRUNCATED = '[Truncated]';

function isPhoneValue(value: unknown): value is string | number {
  return typeof value === 'string' || typeof value === 'number';
}

export function redactCensor(value: unknown, path: string[]): string {
  const field = path[path.length - 1] ?? '';
  if (value === REDACTED) return REDACTED;
  return PHONE_FIELDS.includes(field) && isPhoneValue(value) ? maskPhone(value) : REDACTED;
}

export const PII_MAX_DEPTH = 12;

const NESTED_PII_FIELDS = new Set(['cpf', ...PII_FIELDS]);

const NESTED_PHONE_FIELDS = new Set([
  ...PHONE_FIELDS,
  'phones',
  'phonenumber',
  'phone_number',
  'wa_id',
  'recipient',
  'recipient_id',
]);

function isPlainContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  if (Array.isArray(value)) return true;
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function censorPhone(value: unknown): unknown {
  if (value === undefined) return value;
  if (isPhoneValue(value)) return maskPhone(value);
  if (Array.isArray(value))
    return value.map(item => (isPhoneValue(item) ? maskPhone(item) : REDACTED));
  return REDACTED;
}

const TEXT_FIELDS = new Set(['message', 'stack']);

function censorText(key: string, value: unknown): unknown {
  return TEXT_FIELDS.has(key) && typeof value === 'string' ? maskPiiInText(value) : value;
}

function censorField(key: string, value: unknown): { hit: boolean; value: unknown } {
  const field = key.toLowerCase();
  if (NESTED_PHONE_FIELDS.has(field)) return { hit: true, value: censorPhone(value) };
  if (NESTED_PII_FIELDS.has(field)) {
    return { hit: true, value: value === undefined ? value : REDACTED };
  }
  return { hit: false, value };
}

function redactNode(value: unknown, depth: number, seen: WeakMap<object, unknown>): unknown {
  if (!isPlainContainer(value)) return value;
  const known = seen.get(value);
  if (known !== undefined) return known;
  if (depth > PII_MAX_DEPTH) return TRUNCATED;

  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    seen.set(value, copy);
    for (const item of value) copy.push(redactNode(item, depth + 1, seen));
    return copy;
  }

  const copy: Record<string, unknown> = {};
  seen.set(value, copy);
  for (const [key, child] of Object.entries(value)) {
    const censored = censorField(key, child);
    copy[key] = censored.hit ? censored.value : redactNode(censorText(key, child), depth + 1, seen);
  }
  return copy;
}

export function redactPii<T>(value: T): T {
  return redactNode(value, 0, new WeakMap()) as T;
}

export function sanitizeErr(value: unknown, depth = 0): unknown {
  if (depth > PII_MAX_DEPTH) return TRUNCATED;
  if (Array.isArray(value)) return value.map(item => sanitizeErr(item, depth + 1));
  if (value === null || typeof value !== 'object') return value;
  const copy: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === 'command') continue;
    const censored = censorField(key, child);
    copy[key] = censored.hit ? censored.value : sanitizeErr(censorText(key, child), depth + 1);
  }
  return copy;
}

const SECRET_QUERY_PARAMS = /([?&]hub\.verify_token=)[^&]*/g;

export function redactUrl(url = ''): string {
  return url.replace(SECRET_QUERY_PARAMS, '$1[REDACTED]');
}
