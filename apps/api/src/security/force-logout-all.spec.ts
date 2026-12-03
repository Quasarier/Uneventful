import { describe, expect, it, vi } from 'vitest';
import {
  assertForceLogoutInvocation,
  revokeAllSessions,
  type RevocationResult,
} from '../../scripts/force-logout-all';

describe('force logout all', () => {
  it('requires explicit confirmation and an exact database URL match', () => {
    const databaseUrl = 'postgresql://db.example.test/app';
    expect(() =>
      assertForceLogoutInvocation(['--confirm-force-logout-all'], databaseUrl, 'wrong'),
    ).toThrow(/confirmation/);
    expect(() =>
      assertForceLogoutInvocation(['--confirm-force-logout-all'], databaseUrl, databaseUrl),
    ).not.toThrow();
  });

  it('revokes refresh tokens, increments token versions, audits counts, and disconnects sockets', async () => {
    const create = vi.fn().mockResolvedValue({});
    const transaction = {
      refreshToken: {
        count: vi.fn().mockResolvedValue(4),
        updateMany: vi.fn().mockResolvedValue({ count: 4 }),
      },
      user: {
        count: vi.fn().mockResolvedValue(3),
        updateMany: vi.fn().mockResolvedValue({ count: 3 }),
      },
      auditLog: { create },
    };
    const store = {
      $transaction: vi.fn(
        async (callback: (value: typeof transaction) => Promise<RevocationResult>) =>
          callback(transaction),
      ),
    };
    const publisher = { publish: vi.fn().mockResolvedValue(1) };

    await expect(
      revokeAllSessions(store, publisher, new Date('2026-01-01T00:00:00.000Z')),
    ).resolves.toEqual({ revokedRefreshTokens: 4, tokenVersionsIncremented: 3 });
    expect(transaction.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { revokedAt: null },
      data: { revokedAt: new Date('2026-01-01T00:00:00.000Z') },
    });
    expect(transaction.user.updateMany).toHaveBeenCalledWith({
      data: { tokenVersion: { increment: 1 } },
    });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'security.force_logout_all',
        beforeValues: { activeRefreshTokens: 4, users: 3 },
        afterValues: { revokedRefreshTokens: 4, tokenVersionsIncremented: 3 },
      }),
    });
    expect(publisher.publish).toHaveBeenCalledWith(
      expect.any(String),
      JSON.stringify({ all: true }),
    );
  });
});
