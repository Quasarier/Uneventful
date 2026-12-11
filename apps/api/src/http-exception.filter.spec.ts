import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { HttpExceptionFilter } from './http-exception.filter';

function createHttpHost(path = '/api/v1/events') {
  const response = {
    setHeader: vi.fn(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
  };
  const request: Record<string, unknown> = {
    path,
    method: 'GET',
    baseUrl: '',
    route: undefined,
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => request,
    }),
  };
  return { host, response };
}

describe('HttpExceptionFilter', () => {
  it('normalizes validation errors into a consistent response shape', () => {
    const filter = new HttpExceptionFilter();
    const { host, response } = createHttpHost();

    filter.catch(
      new BadRequestException(['title is required', 'eventId must be a UUID']),
      host as never,
    );

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({
      statusCode: 400,
      code: 'BAD_REQUEST',
      message: 'title is required; eventId must be a UUID',
      path: '/api/v1/events',
    });
  });

  it('never returns internal exception messages or stack traces', () => {
    const filter = new HttpExceptionFilter();
    const { host, response } = createHttpHost();

    filter.catch(new Error('secret database detail\nat internal.file:42'), host as never);

    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.json).toHaveBeenCalledWith({
      statusCode: 500,
      code: 'INTERNAL_SERVER_ERROR',
      message: 'Internal server error',
      path: '/unmatched',
    });
  });

  it('returns a retryable service-unavailable response for database pool exhaustion', () => {
    const filter = new HttpExceptionFilter();
    const { host, response } = createHttpHost('/api/v1/events');
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);

    try {
      filter.catch(new Error('timeout exceeded when trying to connect'), host as never);

      expect(response.status).toHaveBeenCalledWith(503);
      expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '5');
      expect(response.json).toHaveBeenCalledWith({
        statusCode: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Internal server error',
        path: '/unmatched',
      });
      expect(stderr.mock.calls.map(([chunk]) => String(chunk)).join('')).not.toContain(
        'timeout exceeded when trying to connect',
      );
    } finally {
      stderr.mockRestore();
    }
  });

  it('returns a correlation ID and logs only scrubbed metadata for an unhandled server error', () => {
    const filter = new HttpExceptionFilter();
    const { host, response } = createHttpHost('/api/v1/me/data-export/student@example.edu');
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const logError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const logWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      filter.catch(
        new Error(
          'student@example.edu: Maya Chen\r\nAuthorization: Bearer secret-ticket-value <script>alert(1)</script>',
        ),
        host as never,
      );

      expect(response.status).toHaveBeenCalledWith(500);
      expect(response.json).toHaveBeenCalledWith({
        statusCode: 500,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Internal server error',
        path: '/unmatched',
      });
      const correlationId = response.setHeader.mock.calls[0]?.[1];
      expect(response.setHeader).toHaveBeenCalledWith('X-Correlation-ID', expect.any(String));
      const logged = stderr.mock.calls.map(([chunk]) => String(chunk)).join('');
      expect(logged).toContain(correlationId);
      expect(logged).toContain('"event":"http.server_error"');
      expect(logged).not.toContain('student@example.edu');
      expect(logged).not.toContain('Maya Chen');
      expect(logged).not.toContain('secret-ticket-value');
      expect(logError).not.toHaveBeenCalled();
      expect(logWarn).not.toHaveBeenCalled();
    } finally {
      stderr.mockRestore();
      logError.mockRestore();
      logWarn.mockRestore();
    }
  });

  it('normalizes oversized-body parser errors to 413 without exposing parser details', () => {
    const filter = new HttpExceptionFilter();
    const { host, response } = createHttpHost('/api/v1/events');

    filter.catch({ type: 'entity.too.large', message: 'internal parser details' }, host as never);

    expect(response.status).toHaveBeenCalledWith(413);
    expect(response.json).toHaveBeenCalledWith({
      statusCode: 413,
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Request body too large.',
      path: '/api/v1/events',
    });
  });

  it('normalizes excessive URL-encoded parameter errors to 413', () => {
    const filter = new HttpExceptionFilter();
    const { host, response } = createHttpHost('/api/v1/auth');

    filter.catch({ type: 'parameters.too.many' }, host as never);

    expect(response.status).toHaveBeenCalledWith(413);
    expect(response.json).toHaveBeenCalledWith({
      statusCode: 413,
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Too many request body parameters.',
      path: '/api/v1/auth',
    });
  });

  it('uses the route template for 404s so hidden and unknown IDs have identical responses', () => {
    const filter = new HttpExceptionFilter();
    const response = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    const request = {
      path: '/api/v1/events/unknown-or-hidden-id/image',
      method: 'GET',
      baseUrl: '',
      route: { path: '/api/v1/events/:id/image' },
    };
    const host = {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => request,
      }),
    };

    filter.catch(new NotFoundException('Event not found.'), host as never);

    expect(response.json).toHaveBeenCalledWith({
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'Event not found.',
      path: '/api/v1/events/:id/image',
    });
  });

  it('returns identical masked responses for admin-only and unmatched 404s', () => {
    const filter = new HttpExceptionFilter();
    const adminResponse = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
    const unknownResponse = {
      setHeader: vi.fn(),
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    const adminRequest: Record<string, unknown> = {
      path: '/api/v1/admin/users',
      method: 'GET',
      baseUrl: '',
      route: { path: '/api/v1/admin/users' },
      adminOnly: true,
    };
    const unknownRequest: Record<string, unknown> = {
      path: '/api/v1/unknown-route',
      method: 'GET',
      baseUrl: '',
      route: undefined,
    };
    const makeHost = (response: typeof adminResponse, request: Record<string, unknown>) => ({
      switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }),
    });

    filter.catch(
      new NotFoundException('Resource not found.'),
      makeHost(adminResponse, adminRequest) as never,
    );
    filter.catch(
      new NotFoundException('Cannot GET /api/v1/unknown-route'),
      makeHost(unknownResponse, unknownRequest) as never,
    );

    const expected = {
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'Resource not found.',
      path: '/unmatched',
    };
    expect(adminResponse.status).toHaveBeenCalledWith(404);
    expect(unknownResponse.status).toHaveBeenCalledWith(404);
    expect(adminResponse.json).toHaveBeenCalledWith(expected);
    expect(unknownResponse.json).toHaveBeenCalledWith(expected);
    expect(adminResponse.setHeader).not.toHaveBeenCalled();
    expect(unknownResponse.setHeader).not.toHaveBeenCalled();
  });
});
