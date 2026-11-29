import { createHash } from 'node:crypto';

const HASHED_SUBJECT_PATTERN = /^sha256:[a-f0-9]{64}$/;

export function hashGoogleSubject(subject: string): string {
  if (HASHED_SUBJECT_PATTERN.test(subject)) return subject;
  return `sha256:${createHash('sha256').update(subject, 'utf8').digest('hex')}`;
}
