import { Injectable } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import { HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ZodError } from 'zod';
import { AppConfig } from '../config/app-config.service.js';
import { AppLogger } from './logger.service.js';
import { currentRequestContext } from './request-context.js';
import { ProblemException } from './problems.js';
import type { ProblemBody } from './problems.js';

/**
 * Postgres unique violation, unwrapped from Drizzle's `DrizzleQueryError`.
 * Same idiom as `floor.service.ts`; Prisma error codes no longer exist.
 */
function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth += 1) {
    if ((current as { code?: unknown }).code === '23505') return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

function zodIssues(error: ZodError): unknown[] {
  return error.issues.map((issue) => ({
    path: issue.path.join('.'),
    code: issue.code,
    message: issue.message,
  }));
}

/**
 * Single exit point for every error: converts domain/HTTP/Zod/Postgres failures
 * into RFC 9457 `application/problem+json` (AGENTS §6).
 */
@Injectable()
export class ProblemDetailsFilter implements ExceptionFilter {
  constructor(
    private readonly config: AppConfig,
    private readonly logger: AppLogger,
  ) {}

  catch(error: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const response = context.getResponse<Response>();
    const request = context.getRequest<Request>();

    const problem = this.toProblem(error, request);

    if (problem.status >= 500) {
      this.logger.error({ err: error, path: request.originalUrl }, 'unhandled request failure');
    }

    if (problem.status === 429) {
      const retryAfter = typeof problem.retry_after === 'number' ? problem.retry_after : 60;
      response.setHeader('Retry-After', String(retryAfter));
    }

    response.status(problem.status).type('application/problem+json').send(problem);
  }

  private toProblem(error: unknown, request: Request): ProblemBody {
    if (error instanceof ProblemException) return this.decorate(error.problem, request);

    if (error instanceof ZodError) {
      return this.decorate(
        {
          type: 'https://rms.example/errors/validation-failed',
          title: 'Request validation failed',
          status: 400,
          detail: 'One or more fields are invalid.',
          errors: zodIssues(error),
        },
        request,
      );
    }

    if (error instanceof HttpException) {
      const status = error.getStatus();
      const body = error.getResponse();
      const detail =
        typeof body === 'string'
          ? body
          : typeof body === 'object' && body !== null && 'message' in body
            ? String((body as { message: unknown }).message)
            : error.message;
      const errors =
        typeof body === 'object' && body !== null && 'message' in body
          ? (body as { message: unknown }).message
          : undefined;

      return this.decorate(
        {
          type: `https://rms.example/errors/${status >= 500 ? 'internal' : 'bad-request'}`,
          title: status >= 500 ? 'Internal server error' : 'Request rejected',
          status,
          detail,
          ...(Array.isArray(errors) ? { errors } : {}),
        },
        request,
      );
    }

    if (isUniqueViolation(error)) {
      return this.decorate(
        {
          type: 'https://rms.example/errors/conflict',
          title: 'Conflict',
          status: 409,
          detail: 'A record with the same unique key already exists.',
        },
        request,
      );
    }

    return this.decorate(
      {
        type: 'https://rms.example/errors/internal',
        title: 'Internal server error',
        status: 500,
        detail: 'An unexpected error occurred.',
        support_url: this.config.env.SUPPORT_URL,
      },
      request,
    );
  }

  private decorate(problem: ProblemBody, request: Request): ProblemBody {
    const requestId = currentRequestContext()?.requestId;
    return {
      ...problem,
      instance: request.originalUrl,
      ...(problem.status >= 500 ? { support_url: this.config.env.SUPPORT_URL } : {}),
      ...(requestId ? { request_id: requestId } : {}),
    };
  }
}
