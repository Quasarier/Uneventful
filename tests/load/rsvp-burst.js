import http from 'k6/http';
import { check, fail } from 'k6';
import { Rate } from 'k6/metrics';
import { apiBase, createFixture, createSession, deleteFixture } from './common.js';

const invalidResponses = new Rate('rsvp_invalid_responses');
const validRsvpStatuses = new Set(['GOING', 'WAITLISTED']);
const validErrorCodes = new Set([
  'BAD_REQUEST',
  'CONFLICT',
  'FORBIDDEN',
  'HTTP_ERROR',
  'INTERNAL_SERVER_ERROR',
  'NOT_FOUND',
  'TOO_MANY_REQUESTS',
  'UNAUTHORIZED',
]);
const validErrorMessages = new Set([
  'An active student account is required.',
  'Event not found.',
  'Internal server error',
  'Only students can RSVP.',
  'RSVPs are temporarily unavailable.',
  'The API is temporarily unavailable.',
  'This event overlaps another event you are attending.',
  'Too many requests. Try again later.',
  'Too many RSVP requests. Try again later.',
  'You already have an RSVP for this event.',
]);

function parseResponseBody(response) {
  if (!response.body) {
    return { format: 'empty' };
  }
  try {
    const body = JSON.parse(response.body);
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return { format: 'non_object_json' };
    }

    return {
      format: 'json_object',
      ...(Number.isSafeInteger(body.statusCode) ? { statusCode: body.statusCode } : {}),
      ...(typeof body.code === 'string'
        ? { code: validErrorCodes.has(body.code) ? body.code : 'OTHER' }
        : {}),
      ...(typeof body.status === 'string'
        ? { status: validRsvpStatuses.has(body.status) ? body.status : 'OTHER' }
        : {}),
      ...(typeof body.message === 'string' && validErrorMessages.has(body.message)
        ? { message: body.message }
        : {}),
    };
  } catch {
    return { format: 'non_json' };
  }
}

function failureCategory(response, body) {
  if (response.status === 0) {
    return response.error && /timeout/i.test(response.error) ? 'timeout' : 'connection_error';
  }
  if (response.status === 429) return 'rate_limited';
  if (response.status === 408 || response.status === 504) return 'timeout';
  if (response.status >= 500) return 'server_error';
  if (response.status === 409) return 'conflict';
  if (response.status === 201 && body.format === 'json_object') {
    return body.status === undefined ? 'invalid_response_body' : 'unexpected_rsvp_status';
  }
  return 'unexpected_http_status';
}

export const options = {
  scenarios: {
    concurrent_rsvps: {
      executor: 'per-vu-iterations',
      vus: 200,
      iterations: 1,
      maxDuration: '4m',
    },
  },
  thresholds: {
    'http_req_duration{operation:rsvp}': ['p(95)<20000'],
    http_req_failed: ['rate<0.01'],
    rsvp_invalid_responses: ['rate<0.01'],
  },
};

export function setup() {
  const fixture = createFixture({ eventCapacity: 200, studentCount: 200 });
  const students = Array.from({ length: 200 }, (_, index) =>
    createSession(fixture.fixtureId, 'student', index),
  );
  return { ...fixture, students };
}

export default function (data) {
  const student = data.students[__VU - 1];
  const response = http.post(
    `${apiBase}/events/${data.eventId}/rsvp`,
    JSON.stringify({ checkConflicts: false }),
    {
      headers: {
        Authorization: `Bearer ${student.accessToken}`,
        'Content-Type': 'application/json',
      },
      tags: { operation: 'rsvp' },
    },
  );
  let rsvpStatus;
  try {
    rsvpStatus = response.json('status');
  } catch {
    rsvpStatus = undefined;
  }
  const valid = check(response, {
    'RSVP returns a documented status': (res) =>
      res.status === 201 && validRsvpStatuses.has(rsvpStatus),
  });
  invalidResponses.add(!valid);
  if (!valid) {
    const safeBody = parseResponseBody(response);
    console.error(
      `RSVP_FAILURE ${JSON.stringify({
        statusCode: response.status,
        category: failureCategory(response, safeBody),
        ...(response.error_code ? { k6ErrorCode: response.error_code } : {}),
        body: safeBody,
      })}`,
    );
    fail('RSVP load request did not return the documented creation status.');
  }
}

export function teardown(data) {
  deleteFixture(data.fixtureId);
}
