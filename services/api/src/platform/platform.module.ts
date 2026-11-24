import { Global, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AppConfig } from '../config/app-config.service.js';
import { loadEnv } from '../config/env.js';
import { APP_CONFIG } from '../config/tokens.js';
import { DatabaseModule } from './database.module.js';
import { HealthController } from './health.controller.js';
import { AppLogger } from './logger.service.js';
import { MetricsController } from './metrics.controller.js';
import { ProblemDetailsFilter } from './problem-details.filter.js';
import { RateLimitService } from './rate-limit.service.js';
import { RedisModule } from './redis.module.js';
import { TenantService } from './tenant.service.js';

@Global()
@Module({
  imports: [DatabaseModule, RedisModule],
  controllers: [HealthController, MetricsController],
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadEnv() },
    AppConfig,
    AppLogger,
    TenantService,
    RateLimitService,
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
  ],
  exports: [APP_CONFIG, AppConfig, AppLogger, TenantService, RateLimitService],
})
export class PlatformModule {}
