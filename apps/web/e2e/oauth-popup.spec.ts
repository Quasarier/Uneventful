import { expect, test } from '@playwright/test';

const webOrigin = process.env.NEXT_PUBLIC_WEB_ORIGIN ?? 'http://localhost:3000';
const apiBaseUrl = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:3001/api/v1';
const authStartUrl = `${apiBaseUrl}/auth/google`;
const refreshUrl = `${apiBaseUrl}/auth/refresh`;

test('does not trust an OAuth completion signal without a valid API session', async ({ page }) => {
  let refreshRequests = 0;
  await page.context().route(authStartUrl, (route) =>
    route.fulfill({
      status: 200,
      headers: { 'cross-origin-opener-policy': 'same-origin' },
      contentType: 'text/html',
      body: 'Mock OAuth',
    }),
  );
  await page.context().route(refreshUrl, (route) => {
    refreshRequests += 1;
    return route.fulfill({ status: 401 });
  });
  await page.goto('/');

  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await popupPromise;
  await page.evaluate(() => {
    const channel = new BroadcastChannel('uneventful-oauth-completion');
    channel.postMessage({ type: 'uneventful:oauth-complete', status: 'success' });
    channel.close();
  });

  await expect(page.getByRole('status')).toHaveText('Sign-in failed. Please try again.');
  await expect.poll(() => refreshRequests).toBe(1);
});

test('handles OAuth cancellation without requesting a session', async ({ page }) => {
  let refreshRequests = 0;
  await page.context().route(authStartUrl, (route) =>
    route.fulfill({
      status: 303,
      headers: {
        'cross-origin-opener-policy': 'same-origin',
        location: `${webOrigin}/auth/popup?status=error`,
      },
    }),
  );
  await page.context().route(refreshUrl, (route) => {
    refreshRequests += 1;
    return route.fulfill({ status: 401 });
  });
  await page.goto('/');

  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  const popup = await popupPromise;

  await expect(page.getByRole('status')).toHaveText('Sign-in failed. Please try again.');
  await expect.poll(() => popup.isClosed()).toBe(true);
  expect(refreshRequests).toBe(0);
});

test('loads the session after OAuth completes without relying on window.opener', async ({
  page,
}) => {
  let refreshRequests = 0;
  const csrfHeaders: string[] = [];
  await page.context().route(authStartUrl, (route) =>
    route.fulfill({
      status: 303,
      headers: {
        'cross-origin-opener-policy': 'same-origin',
        location: `${webOrigin}/auth/popup?status=success`,
      },
    }),
  );
  await page.context().route(refreshUrl, (route) => {
    refreshRequests += 1;
    csrfHeaders.push(route.request().headers()['x-uneventful-csrf'] ?? '');
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: {
        'access-control-allow-origin': webOrigin,
        'access-control-allow-credentials': 'true',
      },
      body: JSON.stringify({
        accessToken: 'test-token-returned-by-session-api',
        tokenType: 'Bearer',
        expiresIn: 900,
      }),
    });
  });
  await page.goto('/');

  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  const popup = await popupPromise;

  await expect(page.getByRole('status')).toHaveText('Signed in.');
  await expect.poll(() => popup.isClosed()).toBe(true);
  expect(refreshRequests).toBe(1);
  expect(csrfHeaders).toEqual(['1']);
});
