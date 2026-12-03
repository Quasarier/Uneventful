import { Module } from '@nestjs/common';
import { AppConfigModule } from '../config/config.module';
import { DeniedAccessProbeTracker } from './denied-access-probe-tracker';
import { ErrorTrackingService } from './error-tracking.service';
import { MetricsController } from './metrics.controller';
import { MetricsService } from './metrics.service';

@Module({
  imports: [AppConfigModule],
  controllers: [MetricsController],
  providers: [DeniedAccessProbeTracker, ErrorTrackingService, MetricsService],
  exports: [DeniedAccessProbeTracker, ErrorTrackingService, MetricsService],
})
export class MetricsModule {}
