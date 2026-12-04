import { describe, expect, it } from 'vitest';
import { redisConnection } from './redis-connection';

describe('redisConnection', () => {
  it('uses certificate-validated TLS for rediss connections', () => {
    expect(
      redisConnection('rediss://:password@redis.example.edu:6379', 'production', 'test CA bundle'),
    ).toMatchObject({
      tls: { ca: 'test CA bundle', rejectUnauthorized: true },
    });
  });

  it('keeps TLS disabled for local redis connections', () => {
    expect(redisConnection('redis://:password@localhost:6379', 'test')).not.toHaveProperty('tls');
  });

  it('refuses production rediss connections without a CA bundle', () => {
    expect(() =>
      redisConnection('rediss://:password@redis.example.edu:6379', 'production'),
    ).toThrow(/REDIS_TLS_CA_CERT_PATH/);
  });
});
