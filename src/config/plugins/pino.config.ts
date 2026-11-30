import type { IncomingMessage, ServerResponse } from 'node:http';
import { Logger, LoggerModule, type Params, PinoLogger } from 'nestjs-pino';
import { type LoggerOptions, stdSerializers } from 'pino';
import { env } from 'src/config/env';
import type { AppSetup } from '../setup';
import { REDACT_PATHS, redactCensor, redactPii, redactUrl, sanitizeErr } from './log-redaction';
import { createLogStream } from './log-stream';
import { maskLogLine } from './mask-log-line';

const isDev = env.NODE_ENV === 'development';

const level = env.LOG_LEVEL ?? (isDev ? 'debug' : 'info');

type PinoRequest = IncomingMessage & { id?: string | number };

function normalizeLogArgs(args: unknown[]): unknown[] {
  const [first, ...rest] = args;
  return first instanceof Error
    ? [{ err: first }, ...(typeof rest[0] === 'string' ? rest : [first.message, ...rest])]
    : args;
}

const SILENCED_ROUTES = new Set(['/health']);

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
  formatters: { log: object => redactPii(object) },
  hooks: {
    logMethod(args, method) {
      method.apply(this, normalizeLogArgs(args) as Parameters<typeof method>);
    },
    streamWrite: line => maskLogLine(line, redactPii),
  },
  serializers: {
    err: (error: Error) => sanitizeErr(stdSerializers.err(error)),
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
