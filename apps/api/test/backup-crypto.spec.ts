import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const scriptPath = resolve(process.cwd(), '../../scripts/backup-crypto.mjs');
const key = randomBytes(32).toString('base64');
const plaintext = Buffer.from('seeded database backup fixture\n');

function run(mode: 'encrypt' | 'decrypt', input: Buffer, encryptionKey = key) {
  return spawnSync(process.execPath, [scriptPath, mode], {
    env: { ...process.env, BACKUP_ENCRYPTION_KEY_B64: encryptionKey },
    input,
    maxBuffer: 1024 * 1024,
  });
}

describe('encrypted PostgreSQL backup stream', () => {
  it('round-trips an authenticated encrypted backup', () => {
    const encrypted = run('encrypt', plaintext);
    expect(encrypted.status).toBe(0);
    expect(encrypted.stdout).not.toEqual(plaintext);

    const decrypted = run('decrypt', encrypted.stdout);
    expect(decrypted.status).toBe(0);
    expect(decrypted.stdout).toEqual(plaintext);
  });

  it('does not release plaintext when the ciphertext authentication tag is tampered', () => {
    const encrypted = run('encrypt', plaintext);
    expect(encrypted.status).toBe(0);
    const tampered = Buffer.from(encrypted.stdout);
    const tagIndex = tampered.length - 1;
    tampered.writeUInt8(tampered.readUInt8(tagIndex) ^ 0xff, tagIndex);

    const decrypted = run('decrypt', tampered);
    expect(decrypted.status).not.toBe(0);
    expect(decrypted.stdout).toHaveLength(0);
  });

  it('does not release plaintext when the encryption key is wrong', () => {
    const encrypted = run('encrypt', plaintext);
    expect(encrypted.status).toBe(0);

    const decrypted = run('decrypt', encrypted.stdout, randomBytes(32).toString('base64'));
    expect(decrypted.status).not.toBe(0);
    expect(decrypted.stdout).toHaveLength(0);
  });
});
