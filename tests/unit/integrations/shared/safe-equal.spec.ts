import { describe, expect, it } from 'vitest';
import { safeEqual } from 'src/integrations/shared/safe-equal';

describe('safeEqual', () => {
  it('compara strings, inclusive de tamanhos diferentes', () => {
    expect(safeEqual('segredo', 'segredo')).toBe(true);
    expect(safeEqual('segredo', 'segredO')).toBe(false);
    expect(safeEqual('segredo', 'segredo-maior')).toBe(false);
    expect(safeEqual('', '')).toBe(true);
  });
});
