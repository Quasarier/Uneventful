import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppConfigModule } from '../config/config.module';
import type { Environment } from '../config/environment';
import { loadTlsCaCertificate } from '../config/tls-ca';
import { AuthRateLimitModule } from '../auth/auth-rate-limit.module';
import { DatabaseModule } from '../database/database.module';
import { RsvpPromotionOutboxDispatcher } from './rsvp-promotion-outbox.dispatcher';
import { RsvpPromotionProcessor } from './rsvp-promotion.processor';
import { RSVP_PROMOTION_QUEUE } from './rsvp-queue.constants';
import { redisConnection } from './redis-connection';
import { CheckinsController } from './checkins.controller';
import { CheckinsRepository } from './checkins.repository';
import { CheckinsService } from './checkins.service';
import { MyRsvpsController } from './my-rsvps.controller';
import { RsvpsController } from './rsvps.controller';
import { RsvpsRepository } from './rsvps.repository';
import { RsvpsService } from './rsvps.service';
import { TicketSigningService } from './ticket-signing.service';
import { EventDashboardModule } from '../realtime/event-dashboard.module';
import { AnalyticsModule } from '../analytics/analytics.module';
import { MetricsModule } from '../observability/metrics.module';

@Module({
  imports: [
    AppConfigModule,
    EventDashboardModule,
    AnalyticsModule,
    MetricsModule,
    AuthRateLimitModule,
    DatabaseModule,
    BullModule.forRootAsync({
      imports: [AppConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService<Environment, true>) => {
        const nodeEnv = config.get('NODE_ENV', { infer: true });
        const caBundle =
          nodeEnv === 'production'
            ? loadTlsCaCertificate(
                config.get('REDIS_TLS_CA_CERT_PATH', { infer: true }),
                'REDIS_TLS_CA_CERT_PATH',
              )
            : undefined;
        return {
          connection: redisConnection(config.get('REDIS_URL', { infer: true }), nodeEnv, caBundle),
        };
      },
    }),
    BullModule.registerQueue({ name: RSVP_PROMOTION_QUEUE }),
  ],
  controllers: [RsvpsController, MyRsvpsController, CheckinsController],
  providers: [
    RsvpsRepository,
    RsvpsService,
    CheckinsRepository,
    CheckinsService,
    TicketSigningService,
    RsvpPromotionProcessor,
    RsvpPromotionOutboxDispatcher,
  ],
})
export class RsvpsModule {}
