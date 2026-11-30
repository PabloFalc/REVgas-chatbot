import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import scalarApiReference from '@scalar/fastify-api-reference';
import { cleanupOpenApiDoc } from 'nestjs-zod';
import { env } from '../env';
import type { AppSetup } from '../setup';

const { version } = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
  version: string;
};

type DocTokenHeader = string | string[] | undefined;

function isAuthorizedDocRequest(docToken: string | undefined, header: DocTokenHeader): boolean {
  return !docToken || header === docToken || (Array.isArray(header) && header.includes(docToken));
}

function protectDocsWithToken(app: NestFastifyApplication, docToken: string | undefined): void {
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('preHandler', (req, res, done) => {
      if (
        docToken &&
        (req.url.startsWith('/docs') || req.url.startsWith('/openapi.json')) &&
        !isAuthorizedDocRequest(docToken, req.headers['x-doc-token'])
      ) {
        void res.status(401).send({ message: 'Unauthorized' });
        return;
      }

      done();
    });
}

function buildOpenApiDocument(app: NestFastifyApplication) {
  const config = new DocumentBuilder()
    .setTitle('RevGás Chatbot API')
    .setDescription('API do chatbot de WhatsApp da RevGás')
    .addServer(`http://localhost:${env.PORT}`, 'Servidor de desenvolvimento')
    .setVersion(version)
    .build();

  return cleanupOpenApiDoc(SwaggerModule.createDocument(app, config));
}

function serveOpenApiDocument(
  app: NestFastifyApplication,
  document: ReturnType<typeof buildOpenApiDocument>,
  docToken: string | undefined,
): void {
  app
    .getHttpAdapter()
    .getInstance()
    .get('/openapi.json', (req, res) => {
      if (!isAuthorizedDocRequest(docToken, req.headers['x-doc-token'])) {
        return res.status(401).send({ message: 'Unauthorized' });
      }

      res.send(document);
      return undefined;
    });
}

export const swagger: AppSetup = async app => {
  if (env.NODE_ENV === 'production') {
    return;
  }

  const docToken = env.DOC_TOKEN;
  protectDocsWithToken(app, docToken);
  serveOpenApiDocument(app, buildOpenApiDocument(app), docToken);

  await app.register(scalarApiReference, {
    routePrefix: '/docs',
    configuration: {
      url: '/openapi.json',
      theme: 'elysiajs',
      layout: 'modern',
      defaultHttpClient: {
        targetKey: 'js',
        clientKey: 'axios',
      },
    },
  });
};
