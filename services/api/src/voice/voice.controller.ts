import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Surface } from '../auth/decorators/surface.decorator.js';
import { VoiceService } from './voice.service.js';

/**
 * Internal voice bridge (docs/contracts/01-rest-api.md §4). Service-token only;
 * the gateway holds no DB access. Every write lands in `voice_sessions` /
 * `voice_turns` and produces the documented funnel outbox event.
 */
@Controller('i/voice')
@Surface('internal')
export class VoiceController {
  constructor(private readonly voice: VoiceService) {}

  @Post('sessions')
  @HttpCode(201)
  async bootstrap(@Body() body: unknown): Promise<unknown> {
    return this.voice.bootstrap(body);
  }

  @Get('sessions/:id/menu-context')
  async menuContext(@Param('id', new ParseUUIDPipe()) id: string): Promise<unknown> {
    return this.voice.menuContext(id);
  }

  @Post('sessions/:id/turns')
  @HttpCode(201)
  async appendTurn(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<unknown> {
    return this.voice.appendTurn(id, body);
  }

  @Post('sessions/:id/events')
  @HttpCode(201)
  async reportEvent(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<unknown> {
    return this.voice.reportEvent(id, body);
  }

  @Post('sessions/:id/end')
  @HttpCode(200)
  async end(@Param('id', new ParseUUIDPipe()) id: string, @Body() body: unknown): Promise<unknown> {
    return this.voice.end(id, body);
  }
}
