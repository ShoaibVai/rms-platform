import { Injectable } from '@nestjs/common';
import type { LoggerService } from '@nestjs/common';
import pino from 'pino';
import { AppConfig } from '../config/app-config.service.js';
import { currentRequestContext } from './request-context.js';

/**
 * pino JSON logger. pino JSON only in services — no `console.*` (AGENTS §6).
 * Every line carries requestId/traceId when inside a request, and card/credential
 * fields are redacted before serialization (TEC-09).
 */
@Injectable()
export class AppLogger implements LoggerService {
  private readonly logger: pino.Logger;

  constructor(config: AppConfig) {
    this.logger = pino({
      level: config.env.LOG_LEVEL,
      base: undefined,
      timestamp: pino.stdTimeFunctions.isoTime,
      redact: {
        paths: [
          'req.headers.authorization',
          'authorization',
          '*.authorization',
          'password',
          '*.password',
          'password_hash',
          '*.password_hash',
          'card',
          '*.card',
          'card.number',
          '*.card.number',
          'headers.cookie',
        ],
        censor: '[redacted]',
      },
    });
  }

  private bindings(): Record<string, unknown> {
    const context = currentRequestContext();
    return context ? { requestId: context.requestId, traceId: context.traceId } : {};
  }

  log(message: unknown, ...optionalParams: unknown[]): void {
    this.logger.info({ ...this.bindings(), ...this.extras(optionalParams) }, this.asText(message));
  }

  error(message: unknown, ...optionalParams: unknown[]): void {
    this.logger.error({ ...this.bindings(), ...this.extras(optionalParams) }, this.asText(message));
  }

  warn(message: unknown, ...optionalParams: unknown[]): void {
    this.logger.warn({ ...this.bindings(), ...this.extras(optionalParams) }, this.asText(message));
  }

  debug(message: unknown, ...optionalParams: unknown[]): void {
    this.logger.debug({ ...this.bindings(), ...this.extras(optionalParams) }, this.asText(message));
  }

  verbose(message: unknown, ...optionalParams: unknown[]): void {
    this.logger.trace({ ...this.bindings(), ...this.extras(optionalParams) }, this.asText(message));
  }

  fatal(message: unknown, ...optionalParams: unknown[]): void {
    this.logger.fatal({ ...this.bindings(), ...this.extras(optionalParams) }, this.asText(message));
  }

  private asText(message: unknown): string {
    if (typeof message === 'string') return message;
    if (message instanceof Error) return message.message;
    return JSON.stringify(message);
  }

  /** Nest passes a trailing context string and (for error) a stack. */
  private extras(optionalParams: unknown[]): Record<string, unknown> {
    const extras: Record<string, unknown> = {};
    const strings = optionalParams.filter((value): value is string => typeof value === 'string');
    const last = strings.at(-1);
    if (last) extras.context = last;
    const stack = optionalParams.find(
      (value) => typeof value === 'string' && value.includes('\n    at '),
    );
    if (typeof stack === 'string') extras.stack = stack;
    return extras;
  }
}
