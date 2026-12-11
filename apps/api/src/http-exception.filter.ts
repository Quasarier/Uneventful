import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { AuthRateLimitExceededException } from './auth/auth-rate-limit.service';
import { ErrorTrackingService } from './observability/error-tracking.service';
import { scrubErrorReport } from './observability/error-report-scrubber';
import {
  getSafeRouteTemplate,
  type CorrelatedRequest,
} from './observability/request-logging.middleware';
import { VenueConflictException } from './venues/venue-conflict.exception';

function errorCodeFor(status: number): string {
  switch (status) {
    case HttpStatus.BAD_REQUEST:
      return 'BAD_REQUEST';
    case HttpStatus.UNAUTHORIZED:
      return 'UNAUTHORIZED';
    case HttpStatus.FORBIDDEN:
      return 'FORBIDDEN';
    case HttpStatus.NOT_FOUND:
      return 'NOT_FOUND';
    case HttpStatus.CONFLICT:
      return 'CONFLICT';
    case HttpStatus.TOO_MANY_REQUESTS:
      return 'TOO_MANY_REQUESTS';
    case HttpStatus.PAYLOAD_TOO_LARGE:
      return 'PAYLOAD_TOO_LARGE';
    case HttpStatus.SERVICE_UNAVAILABLE:
      return 'SERVICE_UNAVAILABLE';
    default:
      return status >= 500 ? 'INTERNAL_SERVER_ERROR' : 'HTTP_ERROR';
  }
}

function isDatabasePoolTimeout(exception: unknown): boolean {
  return (
    exception instanceof Error && exception.message === 'timeout exceeded when trying to connect'
  );
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  constructor(private readonly errorTracking?: ErrorTrackingService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const response = http.getResponse<Response>();
    const request = http.getRequest<CorrelatedRequest>();
    if (exception instanceof VenueConflictException) {
      response.status(HttpStatus.CONFLICT).json({
        statusCode: HttpStatus.CONFLICT,
        code: errorCodeFor(HttpStatus.CONFLICT),
        message: exception.conflict.message,
        reasons: [...exception.conflict.reasons],
        conflicts: exception.conflict.conflicts.map(({ startAt, endAt }) => ({
          startAt,
          endAt,
        })),
        alternatives: exception.conflict.alternatives.map(
          ({ venueId, name, building, startAt, endAt }) => ({
            venueId,
            name,
            building,
            startAt,
            endAt,
          }),
        ),
        path: request.path,
      });
      return;
    }
    const bodyParserError =
      typeof exception === 'object' && exception !== null && 'type' in exception
        ? exception.type
        : undefined;
    const databasePoolTimeout = isDatabasePoolTimeout(exception);
    const status = databasePoolTimeout
      ? HttpStatus.SERVICE_UNAVAILABLE
      : exception instanceof HttpException
        ? exception.getStatus()
        : bodyParserError === 'entity.too.large' || bodyParserError === 'parameters.too.many'
          ? HttpStatus.PAYLOAD_TOO_LARGE
          : bodyParserError === 'entity.parse.failed'
            ? HttpStatus.BAD_REQUEST
            : HttpStatus.INTERNAL_SERVER_ERROR;
    const body = exception instanceof HttpException ? exception.getResponse() : undefined;
    const rawMessage =
      typeof body === 'object' && body !== null && 'message' in body
        ? body.message
        : exception instanceof HttpException
          ? exception.message
          : bodyParserError === 'entity.too.large'
            ? 'Request body too large.'
            : bodyParserError === 'parameters.too.many'
              ? 'Too many request body parameters.'
              : bodyParserError === 'entity.parse.failed'
                ? 'Invalid request body.'
                : 'Internal server error';
    const message = Array.isArray(rawMessage)
      ? rawMessage.join('; ')
      : typeof rawMessage === 'string'
        ? rawMessage
        : 'Internal server error';
    const maskedAdminNotFound =
      status === HttpStatus.NOT_FOUND && 'adminOnly' in request && request.adminOnly === true;
    const safeRoute = getSafeRouteTemplate(request);
    const path = maskedAdminNotFound
      ? '/unmatched'
      : safeRoute !== '/unmatched'
        ? safeRoute
        : status === HttpStatus.NOT_FOUND || status >= HttpStatus.INTERNAL_SERVER_ERROR
          ? '/unmatched'
          : request.path;
    if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      const correlationId = request.correlationId ?? randomUUID();
      response.setHeader('X-Correlation-ID', correlationId);
      const report = scrubErrorReport(exception, correlationId, status);
      process.stderr.write(
        `${JSON.stringify({
          timestamp: new Date().toISOString(),
          level: 'error',
          ...report,
          method: /^[A-Z]{3,8}$/.test(request.method) ? request.method : 'OTHER',
          route: safeRoute,
        })}\n`,
      );
      this.errorTracking?.capture(exception, correlationId, status);
    }

    if (exception instanceof AuthRateLimitExceededException) {
      response.setHeader('Retry-After', String(exception.retryAfterSeconds));
    } else if (databasePoolTimeout) {
      response.setHeader('Retry-After', '5');
    }

    response.status(status).json({
      statusCode: status,
      code: errorCodeFor(status),
      message:
        status >= 500
          ? 'Internal server error'
          : maskedAdminNotFound
            ? 'Resource not found.'
            : status === HttpStatus.NOT_FOUND && safeRoute === '/unmatched'
              ? 'Resource not found.'
              : message,
      path,
    });
  }
}
