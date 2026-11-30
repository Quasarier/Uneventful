import http from 'k6/http';
import { check, fail } from 'k6';
import { Rate, Trend } from 'k6/metrics';
import { apiBase, createFixture, deleteFixture } from './common.js';

const invalidResponses = new Rate('login_refresh_invalid_responses');
const sessionFamilyRequest = new Trend('session_family_request', true);

export const options = {
  scenarios: {
    login_refresh_burst: {
      executor: 'per-vu-iterations',
      vus: 200,
      iterations: 1,
      maxDuration: '4m',
    },
  },
  thresholds: {
    'http_req_duration{operation:simulated-login}': ['p(95)<5000'],
    'http_req_duration{operation:refresh}': ['p(95)<5000'],
    'http_req_duration{operation:session-family-validation}': ['p(95)<5000'],
    http_req_failed: ['rate<0.01'],
    login_refresh_invalid_responses: ['rate<0.01'],
    session_family_request: ['p(95)<1500'],
  },
};

export function setup() {
  return createFixture({ studentCount: 200, eventCapacity: 200 });
}

export default function (fixture) {
  const sessionResponse = http.post(
    `${apiBase}/__test/e2e/fixtures/${fixture.fixtureId}/session`,
    JSON.stringify({ user: 'student', studentIndex: __VU - 1 }),
    {
      headers: {
        'Content-Type': 'application/json',
        'X-Uneventful-E2E-Secret': __ENV.E2E_TEST_AUTH_BYPASS_SECRET,
      },
      tags: { operation: 'simulated-login' },
    },
  );
  if (sessionResponse.status !== 204) fail('Simulated login did not create a session.');

  const cookie = sessionResponse.headers['Set-Cookie']?.match(
    /__Secure-uneventful_refresh=([^;]+)/,
  )?.[1];
  if (!cookie) fail('Simulated login did not issue a refresh cookie.');

  const refreshResponse = http.post(`${apiBase}/auth/refresh`, null, {
    headers: {
      Cookie: `__Secure-uneventful_refresh=${cookie}`,
      Origin: __ENV.WEB_ORIGIN ?? 'http://localhost:3000',
      'X-Uneventful-CSRF': '1',
    },
    tags: { operation: 'refresh' },
  });
  const refreshValid = check(refreshResponse, {
    'refresh accepted': (res) => res.status === 200,
  });
  invalidResponses.add(!refreshValid);
  if (!refreshValid) fail('Refresh burst request did not return success.');

  const accessToken = refreshResponse.json('accessToken');
  const startedAt = Date.now();
  const authenticatedResponse = http.get(`${apiBase}/auth/me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    tags: { operation: 'session-family-validation' },
  });
  sessionFamilyRequest.add(Date.now() - startedAt);
  const authenticated = check(authenticatedResponse, {
    'session-family lookup accepted': (res) => res.status === 200,
  });
  invalidResponses.add(!authenticated);
  if (!authenticated) fail('Authenticated session-family lookup did not return success.');
}

export function teardown(fixture) {
  deleteFixture(fixture.fixtureId);
}
