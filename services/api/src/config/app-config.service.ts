import { Inject, Injectable } from '@nestjs/common';
import type { Env } from './env.js';
import { APP_CONFIG } from './tokens.js';

/** Typed, validated configuration. Read `env` for raw values. */
@Injectable()
export class AppConfig {
  constructor(@Inject(APP_CONFIG) readonly env: Env) {}

  get isProduction(): boolean {
    return this.env.NODE_ENV === 'production';
  }

  get corsOrigins(): string[] {
    return this.env.CORS_ORIGINS.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);
  }
}
