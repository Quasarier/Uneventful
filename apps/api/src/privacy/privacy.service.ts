import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isIP } from 'node:net';
import {
  AdminAccountDeletionStatus,
  NotificationConsentAction,
  NotificationDeliveryStatus,
  PrivacyConsentType,
  RsvpStatus,
  UserRole,
} from '../../generated/prisma/client';
import type { Prisma } from '../../generated/prisma/client';
import type { AuthPrincipal } from '../auth/auth.types';
import type { AuthenticatedAccessSession } from '../auth/auth.service';
import { AuthRateLimitService } from '../auth/auth-rate-limit.service';
import { AnalyticsCacheService } from '../analytics/analytics-cache.service';
import type { Environment } from '../config/environment';
import { PrismaService } from '../database/prisma.service';
import { hashGoogleSubject } from '../auth/google-subject-hash';
import { cancelPendingRsvpReminders } from '../notifications/notification-outbox';
import {
  ADMIN_DELETION_APPROVAL_WINDOW_MS,
  PRIVACY_NOTICE_VERSION,
  USER_DELETION_REQUEST_VALIDITY_MS,
} from './privacy.constants';
import type { PrivacyConsentDto } from './dto/privacy-consent.dto';

interface LockedUser {
  id: string;
  role: UserRole;
  is_active: boolean;
  deleted_at: Date | null;
  deletion_requested_at: Date | null;
}

interface CancellationRsvp {
  id: string;
  event_id: string;
  status: RsvpStatus;
  capacity: number | null;
}

interface DeletionRequestLock {
  id: string;
  target_user_id: string;
  requested_by_id: string;
  status: AdminAccountDeletionStatus;
  expires_at: Date;
}

type PrivacyTransaction = Prisma.TransactionClient;

function safeAuditIp(value: string): string | null {
  return value.length <= 45 && isIP(value) !== 0 ? value : null;
}

@Injectable()
export class PrivacyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Environment, true>,
    private readonly rateLimit: AuthRateLimitService,
    private readonly analyticsCache: AnalyticsCacheService,
  ) {}

  async getDataExport(
    actor: AuthPrincipal,
    session: AuthenticatedAccessSession | undefined,
    actorIp: string,
  ) {
    await this.requireRecentAuthentication(actor.id, session);

    return this.prisma.$transaction(async (transaction) => {
      const user = await transaction.user.findFirst({
        where: { id: actor.id, isActive: true, deletedAt: null },
        select: {
          email: true,
          firstName: true,
          lastName: true,
          avatarUrl: true,
          role: true,
          createdAt: true,
        },
      });
      if (!user) throw new UnauthorizedException('This account is unavailable.');

      const [
        rsvps,
        notificationPreferences,
        notificationConsents,
        recommendationPreference,
        recommendationConsents,
        privacyConsents,
        pushSubscriptionCount,
        reportsFiled,
      ] = await Promise.all([
        transaction.rsvp.findMany({
          where: { userId: actor.id },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: {
            status: true,
            waitlistPosition: true,
            checkedInAt: true,
            createdAt: true,
            event: {
              select: {
                title: true,
                startAt: true,
                endAt: true,
                club: { select: { name: true } },
                category: { select: { name: true } },
              },
            },
            ticket: { select: { status: true, expiresAt: true } },
          },
        }),
        transaction.notificationPreference.findMany({
          where: { userId: actor.id },
          orderBy: [{ channel: 'asc' }, { type: 'asc' }],
          select: { channel: true, type: true, enabled: true, updatedAt: true },
        }),
        transaction.notificationConsent.findMany({
          where: { userId: actor.id },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { channel: true, type: true, action: true, source: true, createdAt: true },
        }),
        transaction.recommendationPreference.findUnique({
          where: { userId: actor.id },
          select: { personalized: true, updatedAt: true },
        }),
        transaction.recommendationConsent.findMany({
          where: { userId: actor.id },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { action: true, source: true, createdAt: true },
        }),
        transaction.privacyConsent.findMany({
          where: { userId: actor.id },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: {
            type: true,
            action: true,
            source: true,
            noticeVersion: true,
            createdAt: true,
          },
        }),
        transaction.pushSubscription.count({ where: { userId: actor.id } }),
        transaction.moderationReport.findMany({
          where: { reporterId: actor.id },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: {
            targetType: true,
            targetId: true,
            reason: true,
            note: true,
            status: true,
            resolutionAction: true,
            resolutionReason: true,
            createdAt: true,
            resolvedAt: true,
          },
        }),
      ]);

      await transaction.auditLog.create({
        data: {
          actorId: actor.id,
          actorIp: safeAuditIp(actorIp),
          action: 'USER_DATA_EXPORTED',
          entityType: 'User',
          entityId: actor.id,
          reason: 'User requested a personal data export.',
          afterValues: {
            rsvpCount: rsvps.length,
            reportCount: reportsFiled.length,
            pushSubscriptionCount,
          },
        },
      });

      return {
        exportedAt: new Date().toISOString(),
        profile: user,
        rsvps: rsvps.map((rsvp) => ({
          status: rsvp.status,
          waitlistPosition: rsvp.waitlistPosition,
          checkedInAt: rsvp.checkedInAt,
          createdAt: rsvp.createdAt,
          event: {
            title: rsvp.event.title,
            startAt: rsvp.event.startAt,
            endAt: rsvp.event.endAt,
            clubName: rsvp.event.club.name,
            categoryName: rsvp.event.category.name,
          },
          ticket: rsvp.ticket
            ? { status: rsvp.ticket.status, expiresAt: rsvp.ticket.expiresAt }
            : null,
        })),
        notificationPreferences,
        notificationConsents,
        personalization: {
          personalized: recommendationPreference?.personalized ?? true,
          updatedAt: recommendationPreference?.updatedAt ?? null,
          consents: recommendationConsents,
        },
        privacyConsents,
        pushSubscriptionCount,
        reportsFiled,
      };
    });
  }

  async getPrivacyConsents(userId: string): Promise<{
    privacyNoticeVersion: string | null;
    shareAttendeeNameWithOrganizers: boolean;
  }> {
    const records = await this.prisma.privacyConsent.findMany({
      where: {
        userId,
        type: {
          in: [PrivacyConsentType.PRIVACY_NOTICE, PrivacyConsentType.ATTENDEE_NAME_VISIBILITY],
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { type: true, action: true, noticeVersion: true },
    });
    const latest = new Map<PrivacyConsentType, (typeof records)[number]>();
    for (const record of records) {
      if (!latest.has(record.type)) latest.set(record.type, record);
    }

    const notice = latest.get(PrivacyConsentType.PRIVACY_NOTICE);
    const attendeeNames = latest.get(PrivacyConsentType.ATTENDEE_NAME_VISIBILITY);
    return {
      privacyNoticeVersion:
        notice?.action === NotificationConsentAction.GRANTED &&
        notice.noticeVersion === PRIVACY_NOTICE_VERSION
          ? notice.noticeVersion
          : null,
      shareAttendeeNameWithOrganizers: attendeeNames?.action === NotificationConsentAction.GRANTED,
    };
  }

  async updatePrivacyConsents(actor: AuthPrincipal, dto: PrivacyConsentDto) {
    const current = await this.getPrivacyConsents(actor.id);
    await this.prisma.$transaction(async (transaction) => {
      if (dto.acceptPrivacyNotice && current.privacyNoticeVersion !== PRIVACY_NOTICE_VERSION) {
        await transaction.privacyConsent.create({
          data: {
            userId: actor.id,
            type: PrivacyConsentType.PRIVACY_NOTICE,
            action: NotificationConsentAction.GRANTED,
            source: 'SETTINGS',
            noticeVersion: PRIVACY_NOTICE_VERSION,
          },
        });
      }

      if (current.shareAttendeeNameWithOrganizers !== dto.shareAttendeeNameWithOrganizers) {
        await transaction.privacyConsent.create({
          data: {
            userId: actor.id,
            type: PrivacyConsentType.ATTENDEE_NAME_VISIBILITY,
            action: dto.shareAttendeeNameWithOrganizers
              ? NotificationConsentAction.GRANTED
              : NotificationConsentAction.OPTED_OUT,
            source: 'SETTINGS',
          },
        });
      }

      await transaction.auditLog.create({
        data: {
          actorId: actor.id,
          action: 'PRIVACY_CONSENT_UPDATED',
          entityType: 'User',
          entityId: actor.id,
          afterValues: {
            privacyNoticeVersion: dto.acceptPrivacyNotice ? PRIVACY_NOTICE_VERSION : null,
            shareAttendeeNameWithOrganizers: dto.shareAttendeeNameWithOrganizers,
          },
        },
      });
    });
    return this.getPrivacyConsents(actor.id);
  }

  async recordAccountDeletionRequest(
    actor: AuthPrincipal,
    session: AuthenticatedAccessSession | undefined,
    actorIp: string,
  ): Promise<{ requested: true }> {
    await this.requireRecentAuthentication(actor.id, session);
    const now = new Date();
    await this.prisma.$transaction(async (transaction) => {
      const user = await this.lockUser(transaction, actor.id);
      if (!user || !user.is_active || user.deleted_at) {
        throw new UnauthorizedException('This account is unavailable.');
      }
      await transaction.user.update({
        where: { id: actor.id },
        data: { deletionRequestedAt: now },
      });
      await transaction.auditLog.create({
        data: {
          actorId: actor.id,
          actorIp: safeAuditIp(actorIp),
          action: 'USER_ACCOUNT_DELETION_REQUESTED',
          entityType: 'User',
          entityId: actor.id,
          afterValues: { requestedAt: now.toISOString() },
        },
      });
    });
    return { requested: true };
  }

  async deleteOwnAccount(
    actor: AuthPrincipal,
    session: AuthenticatedAccessSession | undefined,
    actorIp: string,
  ): Promise<void> {
    await this.requireRecentAuthentication(actor.id, session);
    await this.deleteAccount(actor.id, actor.id, actorIp, false);
  }

  async createAdminDeletionRequest(
    actor: AuthPrincipal,
    session: AuthenticatedAccessSession | undefined,
    targetUserId: string,
    reasonInput: string,
    actorIp: string,
  ) {
    await this.requireRecentAuthentication(actor.id, session);
    if (actor.role !== UserRole.ADMIN || actor.id === targetUserId) {
      throw new NotFoundException('Account deletion request not found.');
    }

    const reason = reasonInput.trim();
    if (reason.length < 10) throw new ConflictException('A meaningful reason is required.');
    const now = new Date();
    const created = await this.prisma.$transaction(async (transaction) => {
      const target = await this.lockUser(transaction, targetUserId);
      if (
        !target ||
        !target.is_active ||
        target.deleted_at ||
        !target.deletion_requested_at ||
        now.getTime() - target.deletion_requested_at.getTime() > USER_DELETION_REQUEST_VALIDITY_MS
      ) {
        throw new NotFoundException('Account deletion request not found.');
      }
      const pending = await transaction.adminAccountDeletionRequest.findFirst({
        where: {
          targetUserId,
          status: AdminAccountDeletionStatus.PENDING,
          expiresAt: { gt: now },
        },
        select: { id: true },
      });
      if (pending) throw new ConflictException('An account deletion request is already pending.');

      const request = await transaction.adminAccountDeletionRequest.create({
        data: {
          targetUserId,
          requestedById: actor.id,
          reason,
          expiresAt: new Date(now.getTime() + ADMIN_DELETION_APPROVAL_WINDOW_MS),
        },
        select: { id: true, status: true, expiresAt: true },
      });
      await transaction.auditLog.create({
        data: {
          actorId: actor.id,
          actorIp: safeAuditIp(actorIp),
          action: 'ADMIN_ACCOUNT_DELETION_REQUESTED',
          entityType: 'User',
          entityId: targetUserId,
          reason: 'Administrator initiated a user-requested account deletion.',
          afterValues: { status: request.status, expiresAt: request.expiresAt.toISOString() },
        },
      });
      return request;
    });
    return created;
  }

  async approveAdminDeletionRequest(
    actor: AuthPrincipal,
    session: AuthenticatedAccessSession | undefined,
    requestId: string,
    approvalReasonInput: string,
    actorIp: string,
  ) {
    await this.requireRecentAuthentication(actor.id, session);
    if (actor.role !== UserRole.ADMIN) {
      throw new NotFoundException('Account deletion request not found.');
    }
    const approvalReason = approvalReasonInput.trim();
    if (approvalReason.length < 10) throw new ConflictException('A meaningful reason is required.');
    const now = new Date();

    const deletion = await this.prisma.$transaction(async (transaction) => {
      const rows = await transaction.$queryRaw<DeletionRequestLock[]>`
        SELECT "id", "target_user_id", "requested_by_id", "status", "expires_at"
        FROM "admin_account_deletion_requests"
        WHERE "id" = ${requestId}::uuid
        FOR UPDATE
      `;
      const request = rows[0];
      if (
        !request ||
        request.status !== AdminAccountDeletionStatus.PENDING ||
        request.expires_at <= now ||
        request.requested_by_id === actor.id ||
        request.target_user_id === actor.id
      ) {
        throw new NotFoundException('Account deletion request not found.');
      }

      const cacheInvalidation = await this.deleteAccountInTransaction(
        transaction,
        request.target_user_id,
        actor.id,
        actorIp,
        true,
      );
      await transaction.adminAccountDeletionRequest.update({
        where: { id: request.id },
        data: {
          status: AdminAccountDeletionStatus.COMPLETED,
          approvedById: actor.id,
          approvalReason,
          resolvedAt: now,
        },
      });
      await transaction.auditLog.create({
        data: {
          actorId: actor.id,
          actorIp: safeAuditIp(actorIp),
          action: 'ADMIN_ACCOUNT_DELETION_APPROVED',
          entityType: 'User',
          entityId: request.target_user_id,
          reason: 'Second administrator approved a user-requested account deletion.',
          beforeValues: { status: AdminAccountDeletionStatus.PENDING },
          afterValues: { status: AdminAccountDeletionStatus.COMPLETED },
        },
      });
      return { userId: request.target_user_id, ...cacheInvalidation };
    });

    await this.invalidateDeletedUser(deletion.userId, deletion.eventIds);
    return { status: AdminAccountDeletionStatus.COMPLETED };
  }

  private async deleteAccount(
    targetUserId: string,
    actorId: string,
    actorIp: string,
    administratorInitiated: boolean,
  ): Promise<void> {
    const cacheInvalidation = await this.prisma.$transaction(async (transaction) => {
      return this.deleteAccountInTransaction(
        transaction,
        targetUserId,
        actorId,
        actorIp,
        administratorInitiated,
      );
    });
    await this.invalidateDeletedUser(targetUserId, cacheInvalidation.eventIds);
  }

  private async deleteAccountInTransaction(
    transaction: PrivacyTransaction,
    targetUserId: string,
    actorId: string,
    actorIp: string,
    administratorInitiated: boolean,
  ): Promise<{ eventIds: string[] }> {
    await transaction.$queryRaw<Array<{ lock: number }>>`
      SELECT 1 AS lock
      FROM pg_advisory_xact_lock(7412, hashtext('privacy-account-deletion'))
    `;
    const activeAdmins = await transaction.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "users"
      WHERE "role" = ${UserRole.ADMIN} AND "is_active" = TRUE AND "deleted_at" IS NULL
      ORDER BY "id"
      FOR UPDATE
    `;
    const target = await this.lockUser(transaction, targetUserId);
    if (!target || !target.is_active || target.deleted_at) {
      throw new NotFoundException('Account not found.');
    }

    if (target.role === UserRole.ADMIN) {
      if (activeAdmins.length <= 1) {
        throw new ConflictException('The last active administrator cannot be deleted.');
      }
    }

    if (target.role === UserRole.ORGANIZER) {
      const clubs = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT "c"."id"
        FROM "clubs" AS "c"
        INNER JOIN "club_memberships" AS "target_membership"
          ON "target_membership"."club_id" = "c"."id"
        WHERE "target_membership"."user_id" = ${targetUserId}::uuid
          AND "target_membership"."status" = 'ACTIVE'
          AND "c"."deleted_at" IS NULL
        ORDER BY "c"."id"
        FOR UPDATE OF "c", "target_membership"
      `;
      for (const club of clubs) {
        const organizers = await transaction.$queryRaw<Array<{ id: string }>>`
          SELECT "membership"."id"
          FROM "club_memberships" AS "membership"
          INNER JOIN "users" AS "organizer"
            ON "organizer"."id" = "membership"."user_id"
          WHERE "membership"."club_id" = ${club.id}::uuid
            AND "membership"."status" = 'ACTIVE'
            AND "organizer"."role" = ${UserRole.ORGANIZER}
            AND "organizer"."is_active" = TRUE
            AND "organizer"."deleted_at" IS NULL
          ORDER BY "membership"."id"
          FOR UPDATE OF "membership", "organizer"
        `;
        if (organizers.length <= 1) {
          throw new ConflictException('Transfer the club to another organizer before deletion.');
        }
      }
    }

    const affectedEvents = await transaction.$queryRaw<Array<{ event_id: string }>>`
      SELECT DISTINCT "event_id"
      FROM "rsvps"
      WHERE "user_id" = ${targetUserId}::uuid
      ORDER BY "event_id"
    `;
    const now = new Date();
    const cancellations = await transaction.$queryRaw<CancellationRsvp[]>`
      SELECT
        "r"."id",
        "r"."event_id",
        "r"."status",
        "e"."capacity"
      FROM "rsvps" AS "r"
      INNER JOIN "events" AS "e" ON "e"."id" = "r"."event_id"
      WHERE "r"."user_id" = ${targetUserId}::uuid
        AND "e"."start_at" > ${now}
        AND "r"."status" IN (${RsvpStatus.GOING}, ${RsvpStatus.WAITLISTED})
      ORDER BY "e"."id", "r"."id"
      FOR UPDATE OF "r", "e"
    `;
    for (let offset = 0; offset < cancellations.length; offset += 500) {
      const batch = cancellations.slice(offset, offset + 500);
      const ids = batch.map(({ id }) => id);
      await transaction.rsvp.updateMany({
        where: { id: { in: ids } },
        data: { status: RsvpStatus.CANCELLED, waitlistPosition: null },
      });
      await transaction.ticket.updateMany({
        where: { rsvpId: { in: ids }, status: { not: 'REVOKED' } },
        data: { status: 'REVOKED', revokedAt: now },
      });
      const promotions = batch
        .filter(({ status, capacity }) => status === RsvpStatus.GOING && capacity !== null)
        .map(({ event_id }) => ({ eventId: event_id }));
      if (promotions.length > 0) {
        await transaction.rsvpPromotionOutbox.createMany({ data: promotions });
      }
    }

    for (const eventId of new Set(cancellations.map(({ event_id }) => event_id))) {
      await cancelPendingRsvpReminders(transaction, eventId, targetUserId);
    }
    await transaction.notificationDelivery.updateMany({
      where: {
        status: { in: [NotificationDeliveryStatus.PENDING, NotificationDeliveryStatus.PROCESSING] },
        notification: { userId: targetUserId },
      },
      data: { status: NotificationDeliveryStatus.CANCELLED, lockedAt: null },
    });

    await transaction.$executeRaw`
      UPDATE "tickets" AS "ticket"
      SET
        "ticket_id_hash" = encode(
          digest(convert_to(gen_random_uuid()::text, 'UTF8'), 'sha256'),
          'hex'
        ),
        "status" = 'REVOKED'::"ticket_status",
        "revoked_at" = ${now}
      FROM "rsvps" AS "rsvp"
      WHERE "ticket"."rsvp_id" = "rsvp"."id"
        AND "rsvp"."user_id" = ${targetUserId}::uuid
    `;
    await transaction.$executeRaw`
      UPDATE "rsvps"
      SET "user_id" = NULL, "waitlist_position" = NULL
      WHERE "user_id" = ${targetUserId}::uuid
    `;
    await transaction.moderationReport.updateMany({
      where: { reporterId: targetUserId },
      data: { openKey: null, note: null },
    });

    await transaction.notification.deleteMany({ where: { userId: targetUserId } });
    await transaction.notificationPreference.deleteMany({ where: { userId: targetUserId } });
    await transaction.notificationConsent.deleteMany({ where: { userId: targetUserId } });
    await transaction.recommendationPreference.deleteMany({ where: { userId: targetUserId } });
    await transaction.recommendationConsent.deleteMany({ where: { userId: targetUserId } });
    await transaction.privacyConsent.deleteMany({ where: { userId: targetUserId } });
    await transaction.pushSubscription.deleteMany({ where: { userId: targetUserId } });
    await transaction.clubFollow.deleteMany({ where: { userId: targetUserId } });
    await transaction.clubMembership.deleteMany({ where: { userId: targetUserId } });
    await transaction.refreshToken.updateMany({
      where: { userId: targetUserId },
      data: { replacedById: null },
    });
    await transaction.refreshToken.deleteMany({ where: { userId: targetUserId } });

    await transaction.user.update({
      where: { id: targetUserId },
      data: {
        email: `deleted+${targetUserId}@privacy.invalid`,
        googleSubject: hashGoogleSubject(`deleted:${targetUserId}`),
        firstName: 'Deleted',
        lastName: 'User',
        avatarUrl: null,
        role: UserRole.STUDENT,
        isActive: false,
        deletedAt: now,
        deletionRequestedAt: null,
        tokenVersion: { increment: 1 },
      },
    });
    await transaction.auditLog.create({
      data: {
        actorId: actorId,
        actorIp: safeAuditIp(actorIp),
        action: administratorInitiated ? 'ADMIN_ACCOUNT_DELETED' : 'USER_ACCOUNT_DELETED',
        entityType: 'User',
        entityId: targetUserId,
        reason: administratorInitiated
          ? 'Administrator completed a verified user deletion request.'
          : 'User requested account deletion.',
        beforeValues: {
          role: target.role,
          isActive: target.is_active,
          deleted: false,
        },
        afterValues: {
          role: UserRole.STUDENT,
          isActive: false,
          deleted: true,
          attendanceAnonymized: true,
        },
      },
    });
    return { eventIds: affectedEvents.map(({ event_id }) => event_id) };
  }

  private async lockUser(transaction: PrivacyTransaction, userId: string) {
    const rows = await transaction.$queryRaw<LockedUser[]>`
      SELECT
        "id",
        "role",
        "is_active",
        "deleted_at",
        "deletion_requested_at"
      FROM "users"
      WHERE "id" = ${userId}::uuid
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  private async requireRecentAuthentication(
    userId: string,
    session: AuthenticatedAccessSession | undefined,
  ): Promise<void> {
    if (!session || session.principal.id !== userId) {
      throw new UnauthorizedException();
    }
    const now = new Date();
    const refresh = await this.prisma.refreshToken.findFirst({
      where: {
        userId,
        familyId: session.familyId,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      orderBy: [{ googleAuthenticatedAt: 'desc' }, { createdAt: 'desc' }],
      select: { googleAuthenticatedAt: true },
    });
    const maxAge = this.config.get('PRIVACY_REAUTH_WINDOW_MINUTES', { infer: true }) * 60_000;
    if (!refresh || now.getTime() - refresh.googleAuthenticatedAt.getTime() > maxAge) {
      throw new ForbiddenException('A recent Google sign-in is required.');
    }
  }

  private async invalidateDeletedUser(userId: string, eventIds: string[]): Promise<void> {
    await Promise.all([
      this.rateLimit.publishSessionRevocation({ userId }),
      this.analyticsCache.invalidateRecommendations(userId),
      ...eventIds.map((eventId) => this.analyticsCache.invalidateEvent(eventId, userId)),
    ]);
  }
}
