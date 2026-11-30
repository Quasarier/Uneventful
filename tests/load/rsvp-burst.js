import http from 'k6/http';
import { check, fail } from 'k6';
import { Rate } from 'k6/metrics';
import { apiBase, createFixture, createSession, deleteFixture } from './common.js';

const invalidResponses = new Rate('rsvp_invalid_responses');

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
  const valid = check(response, { 'RSVP accepted': (res) => res.status === 201 });
  invalidResponses.add(!valid);
  if (!valid) fail('RSVP load request did not return the expected created status.');
}

export function teardown(data) {
  deleteFixture(data.fixtureId);
}
