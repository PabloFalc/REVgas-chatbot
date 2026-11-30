import { resolve } from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      VIACEP_MODE: 'fake',
      SCHEDULERS_ENABLED: 'false',
      RATE_LIMIT_ENABLED: 'false',
      PRESSURE_ENABLED: 'false',
      DATABASE_URL: 'postgresql://docker:docker@localhost:5432/test_db',
      DOTENV_CONFIG_PATH: '/dev/null',
    },
    include: ['src/**/*.spec.ts', 'docker/**/*.spec.ts', 'scripts/deploy/**/*.spec.ts'],
    alias: {
      src: resolve(__dirname, './src'),
    },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.spec.ts', 'src/**/testing/**', 'src/**/*.d.ts'],
      reporter: ['text', 'text-summary', 'json-summary'],
      thresholds: {
        lines: 92,
        branches: 89,
        'src/modules/conversation/flow/**': { lines: 95 },
        'src/modules/order/**': { lines: 85 },
        'src/infra/cache/**': { lines: 85 },
      },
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
