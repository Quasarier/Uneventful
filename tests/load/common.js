import http from 'k6/http';
import { check, fail } from 'k6';

export const apiBase = __ENV.API_BASE_URL ?? 'http://host.docker.internal:3001/api/v1';
export const apiOrigin = apiBase.replace(/\/api\/v1\/?$/, '');
export const webOrigin = __ENV.WEB_ORIGIN ?? 'http://localhost:3000';

function getTestSecret() {
  const secret = __ENV.E2E_TEST_AUTH_BYPASS_SECRET;
  if (!secret || secret.length < 32) {
    fail('E2E_TEST_AUTH_BYPASS_SECRET must contain at least 32 characters.');
  }
  return secret;
}

export function createFixture(config) {
  const response = http.post(`${apiBase}/__test/e2e/fixtures`, JSON.stringify(config), {
    headers: {
      'Content-Type': 'application/json',
      'X-Uneventful-E2E-Secret': getTestSecret(),
    },
    tags: { phase: 'fixture' },
  });
  if (!check(response, { 'fixture created': (res) => res.status === 201 })) {
    fail('Could not create the isolated load-test fixture.');
  }
  return response.json();
}

export function createSession(fixtureId, user, index) {
  const body = { user };
  if (user === 'student') body.studentIndex = index;
  if (user === 'organizer') body.organizerIndex = index;

  const response = http.post(
    `${apiBase}/__test/e2e/fixtures/${fixtureId}/session`,
    JSON.stringify(body),
    {
      headers: {
        'Content-Type': 'application/json',
        'X-Uneventful-E2E-Secret': getTestSecret(),
      },
      tags: { phase: 'fixture-session' },
    },
  );
  if (response.status !== 204) fail('Could not create a load-test session.');

  const setCookie = response.headers['Set-Cookie'];
  const cookie = setCookie?.match(/__Secure-uneventful_refresh=([^;]+)/)?.[1];
  if (!cookie) fail('Load-test session did not issue a refresh cookie.');

  const refreshed = http.post(`${apiBase}/auth/refresh`, null, {
    headers: {
      Cookie: `__Secure-uneventful_refresh=${cookie}`,
      Origin: webOrigin,
      'X-Uneventful-CSRF': '1',
    },
    tags: { phase: 'fixture-refresh' },
  });
  if (refreshed.status !== 200) fail('Could not obtain an access token for the load test.');
  return {
    accessToken: refreshed.json('accessToken'),
    refreshCookie: cookie,
  };
}

export function deleteFixture(fixtureId) {
  const response = http.del(`${apiBase}/__test/e2e/fixtures/${fixtureId}`, null, {
    headers: { 'X-Uneventful-E2E-Secret': getTestSecret() },
    tags: { phase: 'fixture-cleanup' },
  });
  check(response, { 'fixture deleted': (res) => res.status === 204 });
}
