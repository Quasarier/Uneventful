import type { Environment } from '../config/environment';
import { getRedisCaCertificate } from '../config/tls-ca';

export function redisConnection(
  redisUrl: string,
  nodeEnv: Environment['NODE_ENV'],
  caBundle?: string,
) {
  const url = new URL(redisUrl);
  const database = url.pathname.length > 1 ? Number(url.pathname.slice(1)) : undefined;
  const ca = getRedisCaCertificate(redisUrl, nodeEnv, caBundle);
  return {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: url.port ? Number(url.port) : url.protocol === 'rediss:' ? 6380 : 6379,
    ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    ...(database !== undefined ? { db: database } : {}),
    maxRetriesPerRequest: null,
    ...(url.protocol === 'rediss:'
      ? { tls: { ...(ca ? { ca } : {}), rejectUnauthorized: true } }
      : {}),
  };
}
