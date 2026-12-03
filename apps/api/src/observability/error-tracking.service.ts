import { Inject, Injectable, Optional } from '@nestjs/common';
import type { SafeErrorReport } from './error-report-scrubber';
import { scrubErrorReport } from './error-report-scrubber';

export const ERROR_TRACKING_ADAPTER = Symbol('ERROR_TRACKING_ADAPTER');

export interface ErrorTrackingAdapter {
  capture(report: SafeErrorReport): void | Promise<void>;
}

@Injectable()
export class ErrorTrackingService {
  constructor(
    @Optional()
    @Inject(ERROR_TRACKING_ADAPTER)
    private readonly adapter?: ErrorTrackingAdapter,
  ) {}

  capture(exception: unknown, correlationId: string, status: number): void {
    if (!this.adapter) return;
    const report = scrubErrorReport(exception, correlationId, status);
    try {
      void Promise.resolve(this.adapter.capture(report)).catch(() => this.logDeliveryFailure());
    } catch {
      this.logDeliveryFailure();
    }
  }

  private logDeliveryFailure(): void {
    process.stderr.write(
      `${JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'error',
        event: 'error_tracking.delivery_failed',
      })}\n`,
    );
  }
}
