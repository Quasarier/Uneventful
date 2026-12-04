import { describe, expect, it } from 'vitest';
import { getDatabaseTlsOptions } from './prisma.service';

describe('getDatabaseTlsOptions', () => {
  it('requires certificate-validated TLS in production', () => {
    expect(getDatabaseTlsOptions('production', 'test CA bundle')).toEqual({
      ca: 'test CA bundle',
      rejectUnauthorized: true,
    });
    expect(() => getDatabaseTlsOptions('production')).toThrow(/DATABASE_TLS_CA_CERT_PATH/);
  });

  it('keeps TLS optional outside production', () => {
    expect(getDatabaseTlsOptions('development')).toBe(false);
    expect(getDatabaseTlsOptions('test')).toBe(false);
  });
});
