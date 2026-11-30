import { resolve } from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    include: ['tests/**/*.e2e.spec.ts'],
    globalSetup: ['tests/global-setup-e2e.ts'],
    fileParallelism: false,
    env: {
      REDIS_DB: '1',
      LOG_LEVEL: 'silent',
      SCHEDULERS_ENABLED: 'false',
      RATE_LIMIT_ENABLED: 'false',
      PRESSURE_ENABLED: 'false',
      REVGAS_MODE: 'fake',
      LLM_MODE: 'fake',
      VIACEP_MODE: 'fake',
      WHATSAPP_MODE: 'fake',
      WHATSAPP_PHONE_NUMBER_ID: '1122334455',
      WHATSAPP_APP_SECRET: 'e2e-whatsapp-app-secret-0123456789',
      WHATSAPP_VERIFY_TOKEN: 'e2e-whatsapp-verify-token',
      WHATSAPP_ALLOWED_SENDERS: '',
      CHATWOOT_MODE: 'fake',
      CHATWOOT_INBOX_ID: '1',
      CHATWOOT_WEBHOOK_SECRET: 'e2e-chatwoot-webhook-secret',
    },
    alias: {
      src: resolve(__dirname, './src'),
    },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.spec.ts', 'src/**/testing/**', 'src/**/*.d.ts'],
      reporter: ['text-summary', 'html', 'json-summary'],
    },
  },
  plugins: [
    swc.vite({
      module: { type: 'es6' },
      jsc: {
        parser: {
          syntax: 'typescript',
          decorators: true,
        },
        transform: {
          legacyDecorator: true,
          decoratorMetadata: true,
        },
      },
    }),
  ],
});
