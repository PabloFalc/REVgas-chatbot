import { Module } from '@nestjs/common';
import { HealthModule } from '../health/health.module';
import { DrizzleHealthService } from './drizzle.health';
import { DRIZZLE, drizzleClient } from './drizzle-client';

@Module({
  providers: [drizzleClient, DrizzleHealthService],
  exports: [DrizzleHealthService, DRIZZLE],
  imports: [HealthModule],
})
export class DatabaseModule {}
