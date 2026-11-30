import { Module } from '@nestjs/common';
import { env } from '../../config/env';
import { createLogger } from '../../config/plugins/pino.config';
import { REVGAS_CLIENT, REVGAS_SIMULATED } from './revgas.client';
import { createRevgasClient } from './revgas.factory';
import { isSimulatedMode, resolveRevgasConfig } from './shared/revgas.config';

@Module({
  providers: [
    {
      provide: REVGAS_CLIENT,
      useFactory: () =>
        createRevgasClient(resolveRevgasConfig(env), {
          logger: createLogger('RevgasClient'),
          nodeEnv: env.NODE_ENV,
        }),
    },
    {
      provide: REVGAS_SIMULATED,
      useFactory: () => isSimulatedMode(resolveRevgasConfig(env).mode),
    },
  ],
  exports: [REVGAS_CLIENT, REVGAS_SIMULATED],
})
export class RevgasModule {}
