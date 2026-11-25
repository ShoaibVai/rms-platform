import { Body, Controller, Get, HttpCode, Ip, Post } from '@nestjs/common';
import { Public } from './decorators/public.decorator.js';
import { Surface } from './decorators/surface.decorator.js';
import { CurrentActor } from './decorators/current-actor.decorator.js';
import type { StaffActor } from '../platform/request-context.js';
import { forbidden, rateLimited } from '../platform/problems.js';
import { RateLimitService } from '../platform/rate-limit.service.js';
import { AuthService } from './auth.service.js';
import type { StaffSession } from './auth.service.js';
import { LoginDto, RefreshDto } from './dto/auth.dto.js';
import { AppConfig } from '../config/app-config.service.js';

@Controller('s')
@Surface('staff')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly rateLimits: RateLimitService,
    private readonly config: AppConfig,
  ) {}

  /** TEC-09: 5 attempts/min/IP + argon2id verification. */
  @Public()
  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Ip() ip: string): Promise<StaffSession> {
    const limit = await this.rateLimits.consume(
      `login:${ip}:${dto.email.toLowerCase()}`,
      this.config.env.LOGIN_RATE_LIMIT_PER_MIN,
      60,
    );
    if (!limit.allowed) throw rateLimited(limit.retryAfterSeconds);
    return this.auth.login(dto.email, dto.password);
  }

  @Public()
  @Post('auth/refresh')
  @HttpCode(200)
  async refresh(@Body() dto: RefreshDto): Promise<StaffSession> {
    return this.auth.refresh(dto.refresh_token);
  }

  @Post('auth/logout')
  @HttpCode(204)
  async logout(@Body() dto: RefreshDto): Promise<void> {
    await this.auth.logout(dto.refresh_token);
  }

  @Get('me')
  async me(@CurrentActor() actor: StaffActor): Promise<{
    id: string;
    org_id: string;
    branch_ids: string[];
    role_keys: string[];
    permissions: string[];
  }> {
    if (actor.kind !== 'staff') throw forbidden('Staff route');
    return {
      id: actor.staffId,
      org_id: actor.orgId,
      branch_ids: actor.branchIds,
      role_keys: actor.roleKeys,
      permissions: await this.auth.permissionsFor(actor.orgId, actor.roleKeys),
    };
  }
}
