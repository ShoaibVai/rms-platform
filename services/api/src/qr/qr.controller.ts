import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { IsString, MaxLength, MinLength } from 'class-validator';
import type { GuestSessionResponse } from '@rms/shared-types';
import { Public } from '../auth/decorators/public.decorator.js';
import { QrService } from './qr.service.js';

class GuestSessionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  qr_token!: string;
}

@Controller('g')
export class QrController {
  constructor(private readonly qr: QrService) {}

  @Public()
  @Post('session')
  @HttpCode(201)
  async session(@Body() dto: GuestSessionDto): Promise<GuestSessionResponse> {
    return this.qr.mintSession(dto.qr_token);
  }
}
