import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const readTemplate = (name) =>
  JSON.parse(readFileSync(resolve(root, 'infra', 'aws', name), 'utf8'));

const publicAccess = readTemplate('s3-public-access-block.json');
assert.deepEqual(Object.values(publicAccess), [true, true, true, true]);
console.log('PASS S3 public access is blocked.');

const encryption = readTemplate('s3-encryption.json');
assert.equal(encryption.Rules[0]?.ApplyServerSideEncryptionByDefault?.SSEAlgorithm, 'aws:kms');
assert.match(
  encryption.Rules[0]?.ApplyServerSideEncryptionByDefault?.KMSMasterKeyID ?? '',
  /^\$\{KMS_KEY_ARN\}$/,
);
console.log('PASS S3 server-side KMS encryption is required.');

const cors = readTemplate('s3-cors.json');
assert.ok(cors.CORSRules.length > 0);
assert.ok(cors.CORSRules.every((rule) => rule.AllowedOrigins.length > 0));
assert.ok(cors.CORSRules.every((rule) => !rule.AllowedOrigins.includes('*')));
assert.ok(
  cors.CORSRules.every((rule) =>
    rule.AllowedMethods.every((method) => ['GET', 'HEAD', 'POST', 'PUT'].includes(method)),
  ),
);
console.log('PASS S3 CORS has a fixed origin and restricted methods.');

const lifecycle = readTemplate('s3-lifecycle.json');
assert.ok(
  lifecycle.Rules.some(
    (rule) =>
      rule.Status === 'Enabled' &&
      rule.Filter?.Prefix === 'event-uploads/staging/' &&
      rule.Expiration?.Days === 1 &&
      rule.AbortIncompleteMultipartUpload?.DaysAfterInitiation === 1,
  ),
);
console.log('PASS abandoned staging objects and multipart uploads expire.');

const bucketPolicy = readTemplate('s3-bucket-policy.json');
assert.ok(
  bucketPolicy.Statement.some(
    (statement) =>
      statement.Effect === 'Deny' &&
      statement.Condition?.Bool?.['aws:SecureTransport'] === 'false' &&
      statement.Action === 's3:*' &&
      statement.Resource.every((resource) => resource.includes('${BUCKET_NAME}')),
  ),
);
console.log('PASS bucket policy denies insecure transport.');

const apiPolicy = readTemplate('s3-api-role-policy.json');
const apiStatement = apiPolicy.Statement.find(
  (statement) => statement.Sid === 'EventImageObjectsOnly',
);
assert.deepEqual(apiStatement?.Action, ['s3:GetObject', 's3:PutObject', 's3:DeleteObject']);
assert.deepEqual(apiStatement?.Resource, [
  'arn:aws:s3:::${BUCKET_NAME}/event-uploads/staging/*',
  'arn:aws:s3:::${BUCKET_NAME}/events/*',
]);
console.log('PASS API IAM policy is limited to event image prefixes.');
