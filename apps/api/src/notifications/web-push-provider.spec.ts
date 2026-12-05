import { ConfigService } from '@nestjs/config';
import { Agent } from 'node:https';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Environment } from '../config/environment';
import * as webPush from 'web-push';
import { VapidPushProvider } from './web-push-provider';

vi.mock('web-push', () => ({
  setVapidDetails: vi.fn(),
  sendNotification: vi.fn().mockResolvedValue({ statusCode: 201, body: '', headers: {} }),
}));

describe('VapidPushProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uses the pinned DNS agent for the HTTPS connection', async () => {
    const config = new ConfigService<Environment, true>();
    config.set('WEB_PUSH_VAPID_PUBLIC_KEY', 'public-key');
    config.set('WEB_PUSH_VAPID_PRIVATE_KEY', 'private-key');
    config.set('WEB_PUSH_VAPID_SUBJECT', 'mailto:security@example.edu');
    const provider = new VapidPushProvider(config);

    await provider.send(
      {
        endpoint: 'https://push.example.edu/subscription',
        keys: { p256dh: 'public-key', auth: 'auth-secret' },
      },
      { title: 'CampusPulse update', eventName: 'Campus event', link: '/events' },
      'delivery:subscription',
      {
        hostname: 'push.example.edu',
        addresses: [{ address: '8.8.8.8', family: 4 }],
      },
    );

    const call = vi.mocked(webPush.sendNotification).mock.calls[0];
    expect(call?.[2]?.agent).toBeInstanceOf(Agent);
    const lookup = call?.[2]?.agent?.options.lookup;
    if (!lookup) {
      throw new Error('The Web Push request must use the pinned DNS lookup.');
    }

    await expect(
      new Promise<readonly { address: string; family: number }[]>((resolve, reject) => {
        lookup('push.example.edu', { all: true }, (error, result) => {
          if (error) {
            reject(error);
          } else if (Array.isArray(result)) {
            resolve(result);
          } else {
            reject(new Error('The Web Push agent did not return all pinned addresses.'));
          }
        });
      }),
    ).resolves.toEqual([{ address: '8.8.8.8', family: 4 }]);
  });
});
