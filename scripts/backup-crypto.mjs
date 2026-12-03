import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MAGIC = Buffer.from('EPB1');
const HEADER_LENGTH = MAGIC.length + 12;
const TAG_LENGTH = 16;
const mode = process.argv[2];
const encodedKey = process.env.BACKUP_ENCRYPTION_KEY_B64;
const key = encodedKey ? Buffer.from(encodedKey, 'base64') : undefined;

if (!key || key.length !== 32 || !['encrypt', 'decrypt'].includes(mode)) {
  console.error('Backup crypto requires a valid mode and a 32-byte key.');
  process.exit(2);
}

async function write(buffer) {
  if (!buffer.length) return;
  if (!process.stdout.write(buffer)) {
    await new Promise((resolve) => process.stdout.once('drain', resolve));
  }
}

async function encrypt() {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_LENGTH });
  await write(Buffer.concat([MAGIC, iv]));
  for await (const chunk of process.stdin) {
    await write(cipher.update(chunk));
  }
  await write(cipher.final());
  await write(cipher.getAuthTag());
}

async function decrypt() {
  let header = Buffer.alloc(0);
  let tail = Buffer.alloc(0);
  let decipher;
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'eventpulse-backup-'));
  const temporaryPath = join(temporaryDirectory, 'authenticated-plaintext.sql');
  let temporaryFile;

  try {
    temporaryFile = await open(temporaryPath, 'wx', 0o600);
    for await (const input of process.stdin) {
      let chunk = input;
      if (!decipher) {
        const required = HEADER_LENGTH - header.length;
        header = Buffer.concat([header, chunk.subarray(0, required)]);
        chunk = chunk.subarray(Math.min(required, chunk.length));
        if (header.length < HEADER_LENGTH) continue;
        if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
          throw new Error('Invalid encrypted backup header.');
        }
        decipher = createDecipheriv('aes-256-gcm', key, header.subarray(MAGIC.length), {
          authTagLength: TAG_LENGTH,
        });
      }

      const combined = Buffer.concat([tail, chunk]);
      if (combined.length > TAG_LENGTH) {
        const encrypted = combined.subarray(0, combined.length - TAG_LENGTH);
        tail = combined.subarray(combined.length - TAG_LENGTH);
        await temporaryFile.writeFile(decipher.update(encrypted));
      } else {
        tail = combined;
      }
    }

    if (!decipher || tail.length !== TAG_LENGTH) {
      throw new Error('Encrypted backup is incomplete.');
    }
    decipher.setAuthTag(tail);
    await temporaryFile.writeFile(decipher.final());
    await temporaryFile.sync();
    await temporaryFile.close();
    temporaryFile = undefined;

    for await (const chunk of createReadStream(temporaryPath)) {
      await write(chunk);
    }
  } finally {
    if (temporaryFile) await temporaryFile.close();
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

try {
  if (mode === 'encrypt') {
    await encrypt();
  } else {
    await decrypt();
  }
} catch {
  console.error('Backup encryption or authentication failed.');
  process.exitCode = 1;
}
