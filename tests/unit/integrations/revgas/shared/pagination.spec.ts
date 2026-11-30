import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { pageSchema, RevgasPaginationSchema } from 'src/integrations/revgas/shared/pagination';

describe('pagination schema', () => {
  it('pagination sem has_next passa', () => {
    expect(RevgasPaginationSchema.safeParse({ page: 1, count: 1, total_count: 1 }).success).toBe(
      true,
    );
  });

  it('pageSchema aceita resposta sem data como lista vazia', () => {
    const result = pageSchema(z.object({ id: z.number() })).safeParse({
      pagination: { page: 1, count: 0, total_count: 0, page_size: 100, has_next: false },
    });
    expect(result.success).toBe(true);
    expect(result.data?.data).toEqual([]);
  });

  it('pageSchema recusa resposta sem data com total_count maior que zero', () => {
    const result = pageSchema(z.object({ id: z.number() })).safeParse({
      pagination: { page: 1, count: 1, total_count: 1 },
    });
    expect(result.success).toBe(false);
  });

  it('pageSchema recusa data null', () => {
    const result = pageSchema(z.object({ id: z.number() })).safeParse({
      data: null,
      pagination: { page: 1, count: 0, total_count: 0 },
    });
    expect(result.success).toBe(false);
  });

  it('pageSchema recusa resposta sem pagination', () => {
    expect(pageSchema(z.object({ id: z.number() })).safeParse({ data: [] }).success).toBe(false);
  });

  it('pageSchema recusa data que não é lista', () => {
    const result = pageSchema(z.object({ id: z.number() })).safeParse({
      data: { id: 1 },
      pagination: { page: 1, count: 0, total_count: 0 },
    });
    expect(result.success).toBe(false);
  });
});
