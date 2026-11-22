import { Injectable } from '@nestjs/common';
import type { NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { newRequestContext, runWithRequestContext } from './request-context.js';

const REQUEST_ID_HEADER = 'x-request-id';

/** Accepts W3C `traceparent` (version-traceid-spanid-flags) when present. */
function traceIdFrom(header: string | string[] | undefined): string {
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) return randomUUID();
  const parts = value.split('-');
  const traceId = parts[1];
  return traceId && /^[0-9a-f]{32}$/i.test(traceId) ? traceId : randomUUID();
}

@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(request: Request, response: Response, next: NextFunction): void {
    const headerValue = request.headers[REQUEST_ID_HEADER];
    const requestId = (Array.isArray(headerValue) ? headerValue[0] : headerValue) ?? randomUUID();
    const traceparent = request.headers.traceparent;
    const context = newRequestContext(requestId, traceIdFrom(traceparent));

    response.setHeader(REQUEST_ID_HEADER, requestId);
    runWithRequestContext(context, () => next());
  }
}
