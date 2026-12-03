import { describe, expect, it } from 'vitest';
import { MetricsService } from './metrics.service';

describe('MetricsService', () => {
  it('records bounded HTTP, queue, notification, and socket metric families', () => {
    const metrics = new MetricsService();
    metrics.recordHttpRequest('GET', '/api/v1/auth/google/callback', 401, 25);
    metrics.recordHttpRequest('POST', '/api/v1/admin/users/:id/suspend', 204, 125);
    metrics.recordHttpRequest('GET', '/api/v1/events/:id', 429, 2_500);
    metrics.recordNotificationFailure();
    metrics.recordNotificationDeadLetter();
    metrics.recordQueueBacklog('notification_delivery', 'waiting', 7, 3);
    metrics.recordSocketConnection(1);

    const output = metrics.renderPrometheus();
    expect(output).toContain(
      'uneventful_failed_logins_total{route="/api/v1/auth/google/callback"} 1',
    );
    expect(output).toContain(
      'uneventful_admin_actions_total{route="/api/v1/admin/users/:id/suspend"} 1',
    );
    expect(output).toContain('uneventful_rate_limit_hits_total{route="/api/v1/events/:id"} 1');
    expect(output).toContain('uneventful_notification_failures_total 1');
    expect(output).toContain('uneventful_notification_dead_letters_total 1');
    expect(output).toContain(
      'uneventful_queue_jobs{queue="notification_delivery",state="waiting"} 7',
    );
    expect(output).toContain('uneventful_outbox_pending{outbox="notification_delivery"} 3');
    expect(output).toContain('uneventful_socket_connections 1');
    expect(output).toContain('uneventful_http_request_duration_seconds_count');
  });

  it('collapses hostile dynamic paths to one safe label and bounds cardinality', () => {
    const metrics = new MetricsService();
    const sentinels = [
      'private.student@example.edu',
      'Bearer ticket-secret-value',
      'https://push.example.test/secret-endpoint',
      'Maya-Quasarier',
    ];
    for (const sentinel of sentinels) {
      metrics.recordHttpRequest('GET', `/api/v1/${sentinel}`, 404, 5);
    }

    const output = metrics.renderPrometheus();
    expect(output).toContain('route="/unmatched"');
    for (const sentinel of sentinels) expect(output).not.toContain(sentinel);
    expect(output.match(/uneventful_http_requests_total\{/g)).toHaveLength(1);
  });

  it('rejects invalid backlog values instead of exposing arbitrary labels', () => {
    const metrics = new MetricsService();

    expect(() => metrics.recordQueueBacklog('notification_delivery', 'waiting', -1, 0)).toThrow(
      /non-negative integer/,
    );
    expect(() =>
      metrics.recordQueueBacklog('notification_delivery', 'waiting', 0, Number.NaN),
    ).toThrow(/non-negative integer/);
  });
});
