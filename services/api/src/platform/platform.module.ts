import { Global, Module } from '@nestjs/common';
import { AppConfig } from '../config/app-config.service.js';
import { loadEnv } from '../config/env.js';
import { APP_CONFIG } from '../config/tokens.js';
import { DatabaseModule } from './database.module.js';
import { AppLogger } from './logger.service.js';
import { RateLimitService } from './rate-limit.service.js';
import { RedisModule } from './redis.module.js';
import { TenantService } from './tenant.service.js';

@Global()
@Module({
  imports: [DatabaseModule, RedisModule],
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadEnv() },
    AppConfig,
    AppLogger,
    TenantService,
    RateLimitService,
  ],
  exports: [APP_CONFIG, AppConfig, AppLogger, TenantService, RateLimitService],
})
export class PlatformModule {}
