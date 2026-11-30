import http from 'k6/http';
import { check, fail } from 'k6';
import { Rate } from 'k6/metrics';
import { apiBase, createFixture, createSession, deleteFixture } from './common.js';

const invalidResponses = new Rate('checkin_invalid_responses');

export const options = {
  scenarios: {
    concurrent_checkins: {
      executor: 'per-vu-iterations',
      vus: 50,
      iterations: 1,
      maxDuration: '3m',
    },
  },
  thresholds: {
    'http_req_duration{operation:checkin}': ['p(95)<3000'],
    http_req_failed: ['rate<0.01'],
    checkin_invalid_responses: ['rate<0.01'],
  },
};

export function setup() {
  const fixture = createFixture({ eventCapacity: 50, studentCount: 50 });
  const organizer = createSession(fixture.fixtureId, 'organizer', 0);
  const students = Array.from({ length: 50 }, (_, index) =>
    createSession(fixture.fixtureId, 'student', index),
  );
  const tickets = students.map((student) => {
    const response = http.post(
      `${apiBase}/events/${fixture.eventId}/rsvp`,
      JSON.stringify({ checkConflicts: false }),
      {
        headers: {
          Authorization: `Bearer ${student.accessToken}`,
          'Content-Type': 'application/json',
        },
        tags: { phase: 'checkin-fixture' },
      },
    );
    if (response.status !== 201) fail('Could not prepare an issued check-in ticket.');
    const ticket = response.json('ticketToken');
    if (typeof ticket !== 'string' || ticket.length === 0) {
      fail('RSVP fixture did not return a signed ticket.');
    }
    return ticket;
  });
  return { ...fixture, organizer, tickets };
}

export default function (data) {
  const response = http.post(
    `${apiBase}/events/${data.eventId}/checkins`,
    JSON.stringify({
      ticket: data.tickets[__VU - 1],
      deviceId: `00000000-0000-4000-8000-${String(__VU).padStart(12, '0')}`,
    }),
    {
      headers: {
        Authorization: `Bearer ${data.organizer.accessToken}`,
        'Content-Type': 'application/json',
      },
      tags: { operation: 'checkin' },
    },
  );
  const valid = check(response, { 'check-in recorded': (res) => res.status === 201 });
  invalidResponses.add(!valid);
  if (!valid) fail('Check-in load request did not return the expected created status.');
}

export function teardown(data) {
  deleteFixture(data.fixtureId);
}
