import type { ArgumentMetadata } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { ZodValidationPipe } from 'src/core/pipes/zod-validation.pipe';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

describe('QE-005: erro que não é ZodError no ZodValidationPipe', () => {
  const failure = new Error('falha inesperada no refine');
  const schema = z.object({ name: z.string() }).refine(() => {
    throw failure;
  });

  class ThrowingDto extends createZodDto(schema) {}

  const metadata = { type: 'body', metatype: ThrowingDto } as unknown as ArgumentMetadata;

  it('QE-005 propaga o erro inesperado em vez de devolver undefined', () => {
    const pipe = new ZodValidationPipe();

    expect(() => pipe.transform({ name: 'Ana' }, metadata)).toThrow(failure);
  });
});
