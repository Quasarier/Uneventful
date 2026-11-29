import 'reflect-metadata';
import {
  Body,
  Controller,
  Get,
  Module,
  ParseUUIDPipe,
  Param,
  Post,
  Query,
  ValidationPipe,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { getMetadataStorage } from 'class-validator';
import * as fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as adminPageDtos from '../admin/dto/admin-page.dto';
import * as adminReasonDtos from '../admin/dto/admin-reason.dto';
import * as adminVenueCreateDtos from '../admin/dto/admin-create-venue.dto';
import * as adminVenueUpdateDtos from '../admin/dto/admin-update-venue.dto';
import * as clubVerificationDtos from '../admin/dto/change-club-verification.dto';
import * as moderationReportDtos from '../admin/dto/create-moderation-report.dto';
import * as moderationListDtos from '../admin/dto/list-moderation-reports.dto';
import * as moderationResolveDtos from '../admin/dto/resolve-moderation-report.dto';
import * as analyticsQueryDtos from '../analytics/dto/analytics-query.dto';
import * as recommendationDtos from '../analytics/dto/recommendation-preference.dto';
import * as googleCallbackDtos from '../auth/google-callback.dto';
import * as createEventDtos from '../events/dto/create-event.dto';
import * as imageUploadDtos from '../events/dto/create-image-upload.dto';
import * as listEventDtos from '../events/dto/list-events.dto';
import * as rejectEventDtos from '../events/dto/reject-event.dto';
import * as updateEventDtos from '../events/dto/update-event.dto';
import * as notificationPreferenceDtos from '../notifications/dto/notification-preferences.dto';
import * as pushSubscriptionDtos from '../notifications/dto/push-subscription.dto';
import * as unsubscribeDtos from '../notifications/dto/unsubscribe-token.dto';
import * as accountDeletionReasonDtos from '../privacy/dto/account-deletion-reason.dto';
import * as accountDeletionDtos from '../privacy/dto/delete-account.dto';
import * as privacyConsentDtos from '../privacy/dto/privacy-consent.dto';
import * as checkinManifestDtos from '../rsvps/dto/checkin-manifest-query.dto';
import * as checkinTicketDtos from '../rsvps/dto/checkin-ticket.dto';
import * as createRsvpDtos from '../rsvps/dto/create-rsvp.dto';
import * as attendeeDtos from '../rsvps/dto/list-event-attendees.dto';
import * as manualCheckinLookupDtos from '../rsvps/dto/manual-checkin-lookup.dto';
import * as manualCheckinDtos from '../rsvps/dto/manual-checkin.dto';
import * as syncCheckinDtos from '../rsvps/dto/sync-checkins.dto';
import * as venueConflictDtos from '../venues/dto/check-venue-conflicts.dto';
import * as eventSeriesDtos from '../venues/dto/create-event-series.dto';
import * as recurrenceDtos from '../venues/dto/recurrence-rule.dto';
import * as venueCreateDtos from '../venues/dto/create-venue.dto';
import * as venueUpdateDtos from '../venues/dto/update-venue.dto';
import * as venueHoursDtos from '../venues/dto/venue-availability-hour.dto';
import { HttpExceptionFilter } from '../http-exception.filter';
import { configureRequestBodyLimits } from '../request-body-limits';

type DtoConstructor = new (...args: never[]) => object;
type DtoEntry = { name: string; type: DtoConstructor; path: string; properties: string[] };

const dtoModules: object[] = [
  adminPageDtos,
  adminReasonDtos,
  adminVenueCreateDtos,
  adminVenueUpdateDtos,
  clubVerificationDtos,
  moderationReportDtos,
  moderationListDtos,
  moderationResolveDtos,
  analyticsQueryDtos,
  recommendationDtos,
  googleCallbackDtos,
  createEventDtos,
  imageUploadDtos,
  listEventDtos,
  rejectEventDtos,
  updateEventDtos,
  notificationPreferenceDtos,
  pushSubscriptionDtos,
  unsubscribeDtos,
  accountDeletionReasonDtos,
  accountDeletionDtos,
  privacyConsentDtos,
  checkinManifestDtos,
  checkinTicketDtos,
  createRsvpDtos,
  attendeeDtos,
  manualCheckinLookupDtos,
  manualCheckinDtos,
  syncCheckinDtos,
  venueConflictDtos,
  eventSeriesDtos,
  recurrenceDtos,
  venueCreateDtos,
  venueUpdateDtos,
  venueHoursDtos,
];

function isDtoConstructor(value: unknown): value is DtoConstructor {
  return typeof value === 'function';
}

function getValidatedProperties(type: DtoConstructor): string[] {
  const metadata = getMetadataStorage().getTargetValidationMetadatas(type, '', false, false);
  return [...new Set(metadata.map(({ propertyName }) => propertyName))].sort();
}

function invalidQueryValue(type: DtoConstructor, property: string): string {
  const metadata = getMetadataStorage()
    .getTargetValidationMetadatas(type, '', false, false)
    .filter((entry) => entry.propertyName === property);
  const maximumLength = metadata
    .filter(({ name }) => name === 'isLength' || name === 'maxLength')
    .map(({ name, constraints }) => {
      const maximum = name === 'isLength' ? constraints[1] : constraints[0];
      return typeof maximum === 'number' ? maximum : undefined;
    })
    .find((maximum): maximum is number => maximum !== undefined);
  return maximumLength === undefined
    ? '__invalid_security_fuzz_value__'
    : 'x'.repeat(maximumLength + 1);
}

const dtoEntries: DtoEntry[] = dtoModules
  .flatMap((module) => Object.entries(module))
  .filter(
    ([name, value]) =>
      name.endsWith('Dto') &&
      !['EventAttendeeDto', 'EventAttendeePageDto'].includes(name) &&
      isDtoConstructor(value),
  )
  .map(([name, value]) => ({
    name,
    type: value,
    properties: getValidatedProperties(value),
    path: name
      .replace(/Dto$/, '')
      .replace(/[A-Z]/g, (letter, index) => `${index === 0 ? '' : '-'}${letter.toLowerCase()}`),
  }))
  .sort((left, right) => left.name.localeCompare(right.name));

class FuzzController {}

for (const { name, type, path } of dtoEntries) {
  const bodyMethod = `body${name}`;
  Object.defineProperty(FuzzController.prototype, bodyMethod, {
    configurable: true,
    value: () => ({ accepted: true }),
  });
  const bodyDescriptor = Object.getOwnPropertyDescriptor(FuzzController.prototype, bodyMethod);
  if (!bodyDescriptor) throw new Error(`Could not create body fuzz route for ${name}.`);
  Post(`body/${path}`)(FuzzController.prototype, bodyMethod, bodyDescriptor);
  Body()(FuzzController.prototype, bodyMethod, 0);
  Reflect.defineMetadata('design:paramtypes', [type], FuzzController.prototype, bodyMethod);

  const queryMethod = `query${name}`;
  Object.defineProperty(FuzzController.prototype, queryMethod, {
    configurable: true,
    value: () => ({ accepted: true }),
  });
  const queryDescriptor = Object.getOwnPropertyDescriptor(FuzzController.prototype, queryMethod);
  if (!queryDescriptor) throw new Error(`Could not create query fuzz route for ${name}.`);
  Get(`query/${path}`)(FuzzController.prototype, queryMethod, queryDescriptor);
  Query()(FuzzController.prototype, queryMethod, 0);
  Reflect.defineMetadata('design:paramtypes', [type], FuzzController.prototype, queryMethod);
}

Object.defineProperty(FuzzController.prototype, 'pathParameter', {
  configurable: true,
  value: (id: string) => ({ id }),
});
const pathDescriptor = Object.getOwnPropertyDescriptor(FuzzController.prototype, 'pathParameter');
if (!pathDescriptor) throw new Error('Could not create the path-parameter fuzz route.');
Get('path/:id')(FuzzController.prototype, 'pathParameter', pathDescriptor);
Param('id', new ParseUUIDPipe())(FuzzController.prototype, 'pathParameter', 0);
Reflect.defineMetadata('design:paramtypes', [String], FuzzController.prototype, 'pathParameter');

Controller('__security-fuzz')(FuzzController);
class FuzzModule {}
Module({ controllers: [FuzzController] })(FuzzModule);

const hostileArbitraries: Array<{ name: string; value: fc.Arbitrary<unknown> }> = [
  { name: 'oversized', value: fc.string({ minLength: 66_000, maxLength: 66_000 }) },
  { name: 'unicode', value: fc.constantFrom('雪', '🚀', '\u202e', 'e\u0301') },
  { name: 'null-byte', value: fc.constant('before\u0000after') },
  { name: 'nested-object', value: fc.jsonValue() },
  { name: 'wrong-type', value: fc.oneof(fc.integer(), fc.boolean(), fc.constant(null)) },
  { name: 'large-array', value: fc.array(fc.integer(), { minLength: 2_048, maxLength: 2_048 }) },
  {
    name: 'prototype-pollution-keys',
    value: fc.constant(
      JSON.parse(
        '{"__proto__":{"polluted":"FUZZ-MARKER"},"constructor":{"prototype":{"polluted":"FUZZ-MARKER"}},"prototype":{"polluted":"FUZZ-MARKER"}}',
      ),
    ),
  },
];

let app: NestExpressApplication | undefined;
let baseUrl: string;

describe('property-based API input validation fuzzing', () => {
  beforeAll(async () => {
    app = await NestFactory.create<NestExpressApplication>(FuzzModule, {
      bodyParser: false,
      logger: false,
    });
    configureRequestBodyLimits(app);
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    if (!address || typeof address === 'string') {
      throw new Error('Could not determine the input-fuzz test server address.');
    }
    baseUrl = `http://127.0.0.1:${address.port}/__security-fuzz`;
  }, 30_000);

  afterAll(async () => {
    await app?.close();
  });

  it('returns sanitized 4xx responses for adversarial bodies, queries, and path parameters', async () => {
    expect(dtoEntries.length).toBeGreaterThan(30);
    for (const dto of dtoEntries) {
      expect(dto.properties.length, `${dto.name} has validator metadata`).toBeGreaterThan(0);
      for (const property of dto.properties) {
        const reflectedType = Reflect.getMetadata('design:type', dto.type.prototype, property);
        const marker = `FUZZ-${dto.name}-${property}`;
        const invalidBodyValue =
          reflectedType === Object ? marker : { nested: [marker, { polluted: marker }] };
        const bodyResponse = await fetch(`${baseUrl}/body/${dto.path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ [property]: invalidBodyValue }),
        });
        await expectSanitizedClientError(bodyResponse, marker, `${dto.name}.${property} body`);

        const query = new URLSearchParams({ [property]: invalidQueryValue(dto.type, property) });
        const queryResponse = await fetch(`${baseUrl}/query/${dto.path}?${query}`);
        await expectSanitizedClientError(queryResponse, marker, `${dto.name}.${property} query`);
      }

      for (const adversarial of hostileArbitraries) {
        await fc.assert(
          fc.asyncProperty(adversarial.value, async (value) => {
            const marker = `FUZZ-${dto.name}-${adversarial.name}`;
            const body = JSON.stringify({
              [`__security_fuzz_${dto.name}`]: { value, marker },
            });
            const response = await fetch(`${baseUrl}/body/${dto.path}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body,
            });
            await expectSanitizedClientError(response, marker);

            const queryValue = JSON.stringify({ value, marker }).slice(0, 8_000);
            const query = new URLSearchParams({
              [`__security_fuzz_${dto.name}`]: queryValue,
            });
            const queryResponse = await fetch(`${baseUrl}/query/${dto.path}?${query}`);
            await expectSanitizedClientError(queryResponse, marker);
          }),
          { numRuns: 1 },
        );
      }
    }

    for (const value of ['not-a-uuid', '\u0000', '雪'.repeat(1_000), 'x'.repeat(8_000)]) {
      const response = await fetch(`${baseUrl}/path/${encodeURIComponent(value)}`);
      await expectSanitizedClientError(response);
    }

    expect(({} as { polluted?: string }).polluted).toBeUndefined();
  }, 120_000);
});

async function expectSanitizedClientError(
  response: Response,
  marker?: string,
  context?: string,
): Promise<void> {
  expect(response.status, context).toBeGreaterThanOrEqual(400);
  expect(response.status, context).toBeLessThan(500);
  const responseText = await response.text();
  if (marker) expect(responseText).not.toContain(marker);
  expect(responseText).not.toMatch(/stack|traceback|node_modules|at\s+\w+\s*\(/i);
  expect(responseText).not.toMatch(/access.?token|refresh.?token|ticket.?token/i);
}
