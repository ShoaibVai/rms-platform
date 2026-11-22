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

interface PrismaLikeError {
  code?: unknown;
  meta?: unknown;
}

function isPrismaKnownError(error: unknown): error is PrismaLikeError {
  return (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as { code?: unknown }).code === 'string' &&
    (error as { code: string }).code.startsWith('P')
  );
}

function zodIssues(error: ZodError): unknown[] {
  return error.issues.map((issue) => ({
    path: issue.path.join('.'),
    code: issue.code,
    message: issue.message,
  }));
}

/**
 * Single exit point for every error: converts domain/HTTP/Prisma/Zod failures into
 * RFC 9457 `application/problem+json` (AGENTS §6).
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

    if (isPrismaKnownError(error)) {
      const mapped = this.mapPrisma(error.code as string);
      if (mapped) return this.decorate(mapped, request);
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

  private mapPrisma(code: string): ProblemBody | null {
    switch (code) {
      case 'P2025':
        return {
          type: 'https://rms.example/errors/not-found',
          title: 'Not found',
          status: 404,
          detail: 'The requested record does not exist.',
        };
      case 'P2002':
        return {
          type: 'https://rms.example/errors/conflict',
          title: 'Conflict',
          status: 409,
          detail: 'A record with the same unique key already exists.',
        };
      case 'P2003':
        return {
          type: 'https://rms.example/errors/conflict',
          title: 'Conflict',
          status: 409,
          detail: 'The record is referenced by other data.',
        };
      case 'P2034':
        return {
          type: 'https://rms.example/errors/conflict',
          title: 'Conflict',
          status: 409,
          detail: 'The transaction conflicted with a concurrent write; retry.',
        };
      default:
        return null;
    }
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
