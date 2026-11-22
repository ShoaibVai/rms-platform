import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { AppConfig } from '../config/app-config.service.js';
import { IdempotencyInterceptor } from '../platform/idempotency.interceptor.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { BranchSwitchController } from './branch-switch.controller.js';
import { AuthenticationGuard } from './guards/authentication.guard.js';
import { PermissionsGuard } from './guards/permissions.guard.js';
import { RolesService } from './roles.service.js';
import { SessionLookupService } from './session-lookup.service.js';
import { TokenService } from './token.service.js';

@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => TokenService.jwtOptions(config),
    }),
  ],
  controllers: [AuthController, BranchSwitchController],
  providers: [
    TokenService,
    SessionLookupService,
    RolesService,
    AuthService,
    // Global authentication first, then authorization (registration order matters).
    { provide: APP_GUARD, useClass: AuthenticationGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
  ],
  exports: [TokenService, AuthService, RolesService, SessionLookupService],
})
export class AuthModule {}
