import { Controller, Get, Header } from '@nestjs/common';
import { Public } from '../auth/decorators/public.decorator.js';
import { apiMetrics } from './metrics.js';

/**
 * Prometheus scrape endpoint on the API (`infra/prometheus.yml`, AGENTS §5D).
 * Served on the internal api:3000 listener; nginx never proxies `/metrics`
 * publicly (its REST regex covers only /g /s /a /i).
 */
@Controller()
export class MetricsController {
  @Public()
  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  render(): string {
    return apiMetrics.render();
  }
}
