import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Job, Queue } from 'bullmq';
import { ModerationReportStatus, NotificationDeliveryStatus } from '../../generated/prisma/client';
import type { Prisma } from '../../generated/prisma/client';
import { AnalyticsCacheService } from '../analytics/analytics-cache.service';
import type { Environment } from '../config/environment';
import { PrismaService } from '../database/prisma.service';
import {
  PRIVACY_RETENTION_INTERVAL_MS,
  PRIVACY_RETENTION_JOB,
  PRIVACY_RETENTION_QUEUE,
} from './privacy.constants';

interface RetentionCounts {
  refreshTokensDeleted: number;
  notificationsDeleted: number;
  pushSubscriptionsDeleted: number;
  ticketsDeleted: number;
  checkInsDeleted: number;
  attendanceRowsAnonymized: number;
  reportsDeleted: number;
  recommendationCacheKeysDeleted: number;
}

type PrivacyTransaction = Prisma.TransactionClient;

@Injectable()
export class PrivacyRetentionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Environment, true>,
    private readonly analyticsCache: AnalyticsCacheService,
  ) {}

  async runBatch(now = new Date()): Promise<RetentionCounts> {
    const batchSize = this.config.get('RETENTION_BATCH_SIZE', { infer: true });
    const recommendationCacheKeysDeleted =
      await this.analyticsCache.clearRecommendationCaches(batchSize);
    const refreshCutoff = this.daysAgo(
      now,
      this.config.get('RETENTION_REFRESH_TOKENS_DAYS', { infer: true }),
    );
    const notificationCutoff = this.daysAgo(
      now,
      this.config.get('RETENTION_NOTIFICATION_ROWS_DAYS', { infer: true }),
    );
    const pushCutoff = this.daysAgo(
      now,
      this.config.get('RETENTION_PUSH_SUBSCRIPTIONS_DAYS', { infer: true }),
    );
    const eventCutoff = this.daysAgo(
      now,
      this.config.get('RETENTION_EVENT_DATA_DAYS', { infer: true }),
    );
    const reportCutoff = this.daysAgo(
      now,
      this.config.get('RETENTION_RESOLVED_REPORTS_DAYS', { infer: true }),
    );

    return this.prisma.$transaction(async (transaction) => {
      const refreshTokensDeleted = await this.deleteRefreshTokenBatch(
        transaction,
        refreshCutoff,
        batchSize,
      );

      const terminalStatuses = [
        NotificationDeliveryStatus.SENT,
        NotificationDeliveryStatus.SKIPPED,
        NotificationDeliveryStatus.DEAD_LETTERED,
        NotificationDeliveryStatus.CANCELLED,
      ];
      const oldNotifications = await transaction.notification.findMany({
        where: {
          updatedAt: { lt: notificationCutoff },
          deliveries: {
            every: {
              status: { in: terminalStatuses },
              updatedAt: { lt: notificationCutoff },
            },
          },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: batchSize,
        select: { id: true },
      });
      const notificationsDeleted =
        oldNotifications.length === 0
          ? 0
          : (
              await transaction.notification.deleteMany({
                where: { id: { in: oldNotifications.map(({ id }) => id) } },
              })
            ).count;

      const expiredSubscriptions = await transaction.pushSubscription.findMany({
        where: {
          OR: [{ expiresAt: { lte: now } }, { expiresAt: null, updatedAt: { lt: pushCutoff } }],
        },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take: batchSize,
        select: { id: true },
      });
      const pushSubscriptionsDeleted =
        expiredSubscriptions.length === 0
          ? 0
          : (
              await transaction.pushSubscription.deleteMany({
                where: { id: { in: expiredSubscriptions.map(({ id }) => id) } },
              })
            ).count;

      const oldAttendance = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT "rsvp"."id"
        FROM "rsvps" AS "rsvp"
        INNER JOIN "events" AS "event" ON "event"."id" = "rsvp"."event_id"
        WHERE "event"."end_at" < ${eventCutoff}
          AND (
            "rsvp"."user_id" IS NOT NULL
            OR EXISTS (
              SELECT 1
              FROM "tickets" AS "ticket"
              WHERE "ticket"."rsvp_id" = "rsvp"."id"
            )
          )
        ORDER BY "event"."end_at", "rsvp"."id"
        LIMIT ${batchSize}
        FOR UPDATE OF "rsvp" SKIP LOCKED
      `;
      const attendanceIds = oldAttendance.map(({ id }) => id);
      let checkInsDeleted = 0;
      let ticketsDeleted = 0;
      let attendanceRowsAnonymized = 0;
      if (attendanceIds.length > 0) {
        checkInsDeleted = (
          await transaction.checkIn.deleteMany({
            where: { ticket: { is: { rsvpId: { in: attendanceIds } } } },
          })
        ).count;
        ticketsDeleted = (
          await transaction.ticket.deleteMany({
            where: { rsvpId: { in: attendanceIds } },
          })
        ).count;
        attendanceRowsAnonymized = (
          await transaction.rsvp.updateMany({
            where: { id: { in: attendanceIds }, userId: { not: null } },
            data: { userId: null, waitlistPosition: null },
          })
        ).count;
      }

      const oldReports = await transaction.moderationReport.findMany({
        where: {
          status: ModerationReportStatus.RESOLVED,
          resolvedAt: { lt: reportCutoff },
        },
        orderBy: [{ resolvedAt: 'asc' }, { id: 'asc' }],
        take: batchSize,
        select: { id: true },
      });
      const reportsDeleted =
        oldReports.length === 0
          ? 0
          : (
              await transaction.moderationReport.deleteMany({
                where: { id: { in: oldReports.map(({ id }) => id) } },
              })
            ).count;

      const counts: RetentionCounts = {
        refreshTokensDeleted,
        notificationsDeleted,
        pushSubscriptionsDeleted,
        ticketsDeleted,
        checkInsDeleted,
        attendanceRowsAnonymized,
        reportsDeleted,
        recommendationCacheKeysDeleted,
      };
      await transaction.auditLog.create({
        data: {
          action: 'PRIVACY_RETENTION_BATCH_COMPLETED',
          entityType: 'RetentionJob',
          reason: 'Scheduled privacy retention batch completed.',
          afterValues: { ...counts },
        },
      });
      return counts;
    });
  }

  private async deleteRefreshTokenBatch(
    transaction: PrivacyTransaction,
    cutoff: Date,
    batchSize: number,
  ): Promise<number> {
    const deleted = await transaction.$queryRaw<Array<{ id: string }>>`
      WITH "candidates" AS (
        SELECT "candidate"."id"
        FROM "refresh_tokens" AS "candidate"
        WHERE (
          "candidate"."expires_at" < ${cutoff}
          OR "candidate"."revoked_at" < ${cutoff}
        )
          AND NOT EXISTS (
            SELECT 1
            FROM "refresh_tokens" AS "predecessor"
            WHERE "predecessor"."replaced_by_id" = "candidate"."id"
          )
        ORDER BY "candidate"."updated_at", "candidate"."id"
        LIMIT ${batchSize}
        FOR UPDATE OF "candidate" SKIP LOCKED
      )
      DELETE FROM "refresh_tokens" AS "token"
      USING "candidates"
      WHERE "token"."id" = "candidates"."id"
      RETURNING "token"."id"
    `;
    return deleted.length;
  }

  private daysAgo(now: Date, days: number): Date {
    return new Date(now.getTime() - days * 24 * 60 * 60_000);
  }
}

@Injectable()
@Processor(PRIVACY_RETENTION_QUEUE)
export class PrivacyRetentionProcessor extends WorkerHost {
  private readonly logger = new Logger(PrivacyRetentionProcessor.name);

  constructor(private readonly retention: PrivacyRetentionService) {
    super();
  }

  async process(job: Job<{ scheduledHour: number }>): Promise<void> {
    const scheduledHour = job.data?.scheduledHour;
    if (
      job.name !== PRIVACY_RETENTION_JOB ||
      typeof scheduledHour !== 'number' ||
      !Number.isSafeInteger(scheduledHour) ||
      scheduledHour < 0
    ) {
      throw new Error('Invalid privacy retention job.');
    }
    await this.retention.runBatch();
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<{ scheduledHour: number }> | undefined, error?: Error): void {
    if (job?.name === PRIVACY_RETENTION_JOB) {
      const errorType =
        error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.name)
          ? error.name
          : 'UnknownError';
      const errorCode =
        error &&
        'code' in error &&
        typeof error.code === 'string' &&
        /^[A-Z0-9_]{1,32}$/.test(error.code)
          ? `/${error.code}`
          : '';
      const stackFrames =
        error instanceof Error
          ? error.stack
              ?.split('\n')
              .slice(1, 5)
              .map((frame) => frame.match(/at (?:async )?([A-Za-z0-9_.<>]+)/)?.[1])
              .filter((frame): frame is string => frame !== undefined)
              .join(' <- ')
          : undefined;
      this.logger.error(
        `A privacy retention batch failed and will be retried by BullMQ (${errorType}${errorCode}${stackFrames ? `; ${stackFrames}` : ''}).`,
      );
    }
  }
}

@Injectable()
export class PrivacyRetentionScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrivacyRetentionScheduler.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    @InjectQueue(PRIVACY_RETENTION_QUEUE)
    private readonly queue: Queue,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.enqueue().catch(() => {
        this.logger.error('Could not enqueue the scheduled privacy retention batch.');
      });
    }, PRIVACY_RETENTION_INTERVAL_MS);
    this.timer.unref();
    void this.enqueue().catch(() => {
      this.logger.error('Could not enqueue the initial privacy retention batch.');
    });
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private enqueue(): Promise<unknown> {
    const scheduledHour = Math.floor(Date.now() / PRIVACY_RETENTION_INTERVAL_MS);
    return this.queue.add(
      PRIVACY_RETENTION_JOB,
      { scheduledHour },
      {
        jobId: `privacy-retention-${scheduledHour}`,
        attempts: 3,
        backoff: { type: 'exponential', delay: 1_000 },
        removeOnComplete: { age: 24 * 60 * 60, count: 24 },
        removeOnFail: { age: 7 * 24 * 60 * 60, count: 100 },
      },
    );
  }
}
