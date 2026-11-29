import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AuthRateLimitModule } from '../auth/auth-rate-limit.module';
import { AppConfigModule } from '../config/config.module';
import { DatabaseModule } from '../database/database.module';
import { AnalyticsModule } from '../analytics/analytics.module';
import { AdminPrivacyController, PrivacyController } from './privacy.controller';
import {
  PrivacyRetentionProcessor,
  PrivacyRetentionScheduler,
  PrivacyRetentionService,
} from './privacy-retention.worker';
import { PrivacyService } from './privacy.service';
import { PRIVACY_RETENTION_QUEUE } from './privacy.constants';

@Module({
  imports: [
    AppConfigModule,
    AuthModule,
    AuthRateLimitModule,
    DatabaseModule,
    AnalyticsModule,
    BullModule.registerQueue({ name: PRIVACY_RETENTION_QUEUE }),
  ],
  controllers: [PrivacyController, AdminPrivacyController],
  providers: [
    PrivacyService,
    PrivacyRetentionService,
    PrivacyRetentionProcessor,
    PrivacyRetentionScheduler,
  ],
})
export class PrivacyModule {}
