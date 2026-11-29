import type { IncomingMessage, ServerResponse } from 'node:http';
import { Logger, LoggerModule, type Params, PinoLogger } from 'nestjs-pino';
import { type LoggerOptions, stdSerializers } from 'pino';
import { env } from 'src/config/env';
import { maskPhone } from 'src/utils/mask';
import type { AppSetup } from '../setup';
import { createLogStream } from './log-stream';

const isDev = env.NODE_ENV === 'development';
const isTest = env.NODE_ENV === 'test';

const level = env.LOG_LEVEL ?? (isTest ? 'silent' : isDev ? 'debug' : 'info');

type PinoRequest = IncomingMessage & { id?: string | number };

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

export function redactCensor(value: unknown, path: string[]): string {
  const field = path[path.length - 1] ?? '';
  const isPhoneValue = typeof value === 'string' || typeof value === 'number';
  return PHONE_FIELDS.includes(field) && isPhoneValue ? maskPhone(value) : '[REDACTED]';
}

const SILENCED_ROUTES = new Set(['/health']);

const SECRET_QUERY_PARAMS = /([?&]hub\.verify_token=)[^&]*/g;

export function redactUrl(url = ''): string {
  return url.replace(SECRET_QUERY_PARAMS, '$1[REDACTED]');
}

export const pino: AppSetup = app => {
  app.useLogger(app.get(Logger));
};

const baseOptions: LoggerOptions = {
  level,
  base: isDev
    ? undefined
    : {
        service: process.env.npm_package_name ?? 'api',
        env: env.NODE_ENV,
      },
  redact: { paths: REDACT_PATHS, censor: redactCensor },
  serializers: {
    err: stdSerializers.err,
    req: (req: PinoRequest) => ({ id: req.id, method: req.method, url: redactUrl(req.url) }),
    res: (res: ServerResponse) => ({ statusCode: res.statusCode }),
  },
};

const httpOptions = {
  ...baseOptions,
  customLogLevel: (req: IncomingMessage, res: ServerResponse, err?: Error) => {
    const pinoReq = req as PinoRequest;
    const path = (pinoReq.url ?? '').split('?')[0];
    if (SILENCED_ROUTES.has(path)) return 'silent';
    if (err || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },
  customSuccessMessage: (req: IncomingMessage, res: ServerResponse, responseTime: number) => {
    const pinoReq = req as PinoRequest;
    return `(${pinoReq.id}) ${pinoReq.method} ${redactUrl(pinoReq.url)} ${res.statusCode} ${Math.round(responseTime)}ms`;
  },
  customErrorMessage: (req: IncomingMessage, res: ServerResponse, err: Error) => {
    const pinoReq = req as PinoRequest;
    return `(${pinoReq.id}) ${pinoReq.method} ${redactUrl(pinoReq.url)} ${res.statusCode} - ${err?.message ?? 'error'}`;
  },
};

function pinoHttpParams(): Params['pinoHttp'] {
  const stream = createLogStream({ pretty: isDev, file: env.LOG_FILE });
  return stream ? [httpOptions, stream] : httpOptions;
}

export const configPino = LoggerModule.forRoot({ pinoHttp: pinoHttpParams() });

export function createLogger(context: string): PinoLogger {
  const logger = new PinoLogger({ pinoHttp: pinoHttpParams() });
  logger.setContext(context);
  return logger;
}
