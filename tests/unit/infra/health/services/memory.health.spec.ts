import { env } from 'src/config/env';
import { MemoryHealthService } from 'src/infra/health/services/memory.health';

const registry = { register: () => {} };
const heapLimit = env.PRESSURE_MAX_HEAP_BYTES;
const rssLimit = env.PRESSURE_MAX_RSS_BYTES;

function checkWith(heapUsed: number, rss: number, heapTotal = heapUsed) {
  vi.spyOn(process, 'memoryUsage').mockReturnValue({
    heapUsed,
    heapTotal,
    rss,
    external: 0,
    arrayBuffers: 0,
  });
  return new MemoryHealthService(registry as never).check();
}

describe('MemoryHealthService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('fica ok com heap perto do heapTotal e longe do limite do env', () => {
    const result = checkWith(50_000_000, 100_000_000, 50_500_000);

    expect(result.status).toBe('ok');
    expect(result.details).toMatchObject({
      heapUsed: 50_000_000,
      rss: 100_000_000,
      maxHeapBytes: heapLimit,
      maxRssBytes: rssLimit,
    });
  });

  it('fica warning entre 70% e 90% do limite e error acima', () => {
    expect(checkWith(heapLimit * 0.7 - 1, 0).status).toBe('ok');
    expect(checkWith(heapLimit * 0.7, 0).status).toBe('warning');
    expect(checkWith(heapLimit * 0.9, 0).status).toBe('warning');
    expect(checkWith(heapLimit * 0.9 + 1, 0).status).toBe('error');
    expect(checkWith(0, rssLimit * 0.8).status).toBe('warning');
    expect(checkWith(0, rssLimit * 0.95).status).toBe('error');
    expect(checkWith(heapLimit * 0.1, rssLimit * 0.95).status).toBe('error');
  });
});
