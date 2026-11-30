import { type Env, envConfigSchema } from 'src/config/env';
import { resolveViacepConfig } from 'src/integrations/viacep/shared/viacep.config';
import { describe, expect, it } from 'vitest';

const base = { DATABASE_URL: 'postgresql://docker:docker@localhost:5432/revgas' };

const parse = (extra: Record<string, unknown> = {}): Env =>
  envConfigSchema.parse({ ...base, ...extra });

describe('resolveViacepConfig', () => {
  it('usa live sem VIACEP_MODE, com os padrões', () => {
    expect(resolveViacepConfig(parse({ NODE_ENV: 'development' }))).toEqual({
      mode: 'live',
      baseUrl: 'https://viacep.com.br/ws',
      timeoutMs: 5000,
    });
  });

  it('usa o VIACEP_MODE explícito, inclusive fake', () => {
    expect(resolveViacepConfig(parse({ VIACEP_MODE: 'fake' })).mode).toBe('fake');
  });

  it('respeita VIACEP_MODE e remove a barra final da URL', () => {
    const config = resolveViacepConfig(
      parse({ VIACEP_MODE: 'live', VIACEP_API_URL: 'https://x.test/ws/' }),
    );
    expect(config.mode).toBe('live');
    expect(config.baseUrl).toBe('https://x.test/ws');
  });
});
