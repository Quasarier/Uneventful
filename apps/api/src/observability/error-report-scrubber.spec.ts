import { describe, expect, it, vi } from 'vitest';
import { ErrorTrackingService } from './error-tracking.service';
import type { SafeErrorReport } from './error-report-scrubber';
import { scrubErrorReport } from './error-report-scrubber';

describe('scrubErrorReport', () => {
  it('keeps bounded error metadata and excludes hostile personal and request data', () => {
    const sentinels = [
      'student@example.edu',
      'Bearer ticket-token-secret',
      'refresh-cookie-secret',
      'https://push.example.test/private-endpoint',
      'request-body-personal-value',
      'Maya Chen',
    ];
    const error = Object.assign(new Error(sentinels.join(' ')), {
      code: 'P2002',
      meta: {
        modelName: 'User',
        field_name: 'email',
        body: sentinels[0],
        token: sentinels[1],
      },
    });

    const report = scrubErrorReport(error, 'a18d36c1-b196-4cc7-9be6-cc9649d175bc', 500);
    const serialized = JSON.stringify(report);

    expect(report).toEqual({
      event: 'http.server_error',
      correlationId: 'a18d36c1-b196-4cc7-9be6-cc9649d175bc',
      status: 500,
      errorType: 'Error',
      errorCode: 'P2002',
      model: 'User',
      field: 'email',
    });
    for (const sentinel of sentinels) expect(serialized).not.toContain(sentinel);
  });

  it('sends only scrubbed payloads to an optional provider adapter', async () => {
    const capture = vi.fn<(report: SafeErrorReport) => void>();
    const service = new ErrorTrackingService({ capture });
    const error = new Error('student@example.edu access-token-secret');

    service.capture(error, 'e2b00b6f-4339-4c84-97e4-0e0036c416c2', 503);
    await Promise.resolve();

    expect(capture).toHaveBeenCalledWith({
      event: 'http.server_error',
      correlationId: 'e2b00b6f-4339-4c84-97e4-0e0036c416c2',
      status: 503,
      errorType: 'Error',
    });
    expect(JSON.stringify(capture.mock.calls)).not.toContain('student@example.edu');
    expect(new ErrorTrackingService().capture(error, 'id', 500)).toBeUndefined();
  });
});
