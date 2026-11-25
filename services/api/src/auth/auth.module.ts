import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AppConfig } from '../config/app-config.service.js';
import { AuthService } from './auth.service.js';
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
  providers: [TokenService, SessionLookupService, RolesService, AuthService],
  exports: [TokenService, AuthService, RolesService, SessionLookupService],
})
export class AuthModule {}
