import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';

export function loadTlsCaCertificate(path: string | undefined, setting: string): string {
  if (!path) {
    throw new Error(`${setting} is required for production TLS connections.`);
  }

  let bundle: string;
  try {
    // This is a trusted, deployment-configured CA path, never request input.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    bundle = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`${setting} must reference a readable CA certificate bundle.`);
  }

  const certificates = [
    ...bundle.matchAll(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g),
  ];
  if (certificates.length === 0) {
    throw new Error(`${setting} must reference a valid PEM CA certificate bundle.`);
  }

  try {
    for (const [pem] of certificates) {
      if (!new X509Certificate(pem).ca) {
        throw new Error('Certificate is not a CA.');
      }
    }
  } catch {
    throw new Error(`${setting} must reference a valid PEM CA certificate bundle.`);
  }

  return bundle;
}

export function getRedisCaCertificate(
  redisUrl: string,
  nodeEnv: 'development' | 'test' | 'production',
  caBundle: string | undefined,
): string | undefined {
  if (new URL(redisUrl).protocol !== 'rediss:') {
    return undefined;
  }
  if (nodeEnv === 'production' && !caBundle) {
    throw new Error('REDIS_TLS_CA_CERT_PATH is required for production TLS connections.');
  }
  return caBundle;
}
