import { Injectable } from '@nestjs/common';
import { normalizeRouteTemplate } from './route-template';

const HISTOGRAM_BUCKETS_SECONDS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']);

type MetricQueue = 'notification_delivery' | 'rsvp_promotion';
type QueueState = 'waiting' | 'active' | 'delayed' | 'failed';
type Counter = { name: string; labels: Record<string, string>; value: number };
type Histogram = {
  labels: Record<string, string>;
  buckets: Map<number, number>;
  count: number;
  sum: number;
};

function escapeLabel(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n');
}

function renderLabels(labels: Record<string, string>, extra?: [string, string]): string {
  const entries = Object.entries({ ...labels, ...(extra ? { [extra[0]]: extra[1] } : {}) }).sort(
    ([left], [right]) => left.localeCompare(right),
  );
  return entries.length
    ? `{${entries.map(([key, value]) => `${key}="${escapeLabel(value)}"`).join(',')}}`
    : '';
}

function seriesKey(name: string, labels: Record<string, string>): string {
  return `${name}:${JSON.stringify(labels)}`;
}

@Injectable()
export class MetricsService {
  private readonly counters = new Map<string, Counter>();
  private readonly histograms = new Map<string, Histogram>();
  private readonly queueJobs = new Map<string, number>();
  private readonly outboxBacklogs = new Map<string, number>();
  private socketConnections = 0;

  recordHttpRequest(
    methodInput: string,
    routeInput: unknown,
    statusInput: number,
    durationMs: number,
  ): void {
    const method = HTTP_METHODS.has(methodInput) ? methodInput : 'OTHER';
    const route = normalizeRouteTemplate(method, routeInput);
    const status =
      Number.isInteger(statusInput) && statusInput >= 100 && statusInput <= 599
        ? String(statusInput)
        : '500';
    const labels = { method, route, status };
    this.increment('uneventful_http_requests_total', labels);

    const statusCode = Number(status);
    if (statusCode >= 500) this.increment('uneventful_http_server_errors_total', { route });
    if (statusCode === 401 && route.startsWith('/api/v1/auth/google')) {
      this.increment('uneventful_failed_logins_total', { route });
    }
    if (statusCode === 403) this.increment('uneventful_http_forbidden_total', { route });
    if (statusCode === 404) this.increment('uneventful_masked_404_total', { route });
    if (statusCode === 429) this.increment('uneventful_rate_limit_hits_total', { route });
    if (method !== 'GET' && route.startsWith('/api/v1/admin/') && statusCode < 400) {
      this.increment('uneventful_admin_actions_total', { route });
    }

    const seconds = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs / 1_000 : 0;
    const histogramKey = seriesKey('uneventful_http_request_duration_seconds', { method, route });
    let histogram = this.histograms.get(histogramKey);
    if (!histogram) {
      histogram = {
        labels: { method, route },
        buckets: new Map(HISTOGRAM_BUCKETS_SECONDS.map((bucket) => [bucket, 0])),
        count: 0,
        sum: 0,
      };
      this.histograms.set(histogramKey, histogram);
    }
    histogram.count += 1;
    histogram.sum += seconds;
    for (const bucket of HISTOGRAM_BUCKETS_SECONDS) {
      if (seconds <= bucket)
        histogram.buckets.set(bucket, (histogram.buckets.get(bucket) ?? 0) + 1);
    }
  }

  recordNotificationFailure(): void {
    this.increment('uneventful_notification_failures_total');
  }

  recordNotificationDeadLetter(): void {
    this.increment('uneventful_notification_dead_letters_total');
  }

  recordQueueBacklog(
    queue: MetricQueue,
    state: QueueState,
    count: number,
    outboxPending: number,
  ): void {
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new Error('Queue backlog must be a non-negative integer.');
    }
    if (!Number.isSafeInteger(outboxPending) || outboxPending < 0) {
      throw new Error('Outbox backlog must be a non-negative integer.');
    }
    this.queueJobs.set(`${queue}:${state}`, count);
    this.outboxBacklogs.set(queue, outboxPending);
  }

  recordSocketConnection(delta: 1 | -1): void {
    this.socketConnections = Math.max(0, this.socketConnections + delta);
  }

  renderPrometheus(): string {
    const lines: string[] = [];
    const counters = [
      ['uneventful_http_requests_total', 'HTTP requests by method, route template, and status.'],
      ['uneventful_http_server_errors_total', 'HTTP server errors by route template.'],
      ['uneventful_failed_logins_total', 'Failed Google login callbacks by route template.'],
      ['uneventful_http_forbidden_total', 'Forbidden responses by route template.'],
      ['uneventful_masked_404_total', 'Masked not-found responses by route template.'],
      ['uneventful_rate_limit_hits_total', 'Rate-limited requests by route template.'],
      ['uneventful_admin_actions_total', 'Successful administrator mutations by route template.'],
      ['uneventful_notification_failures_total', 'Notification delivery failures.'],
      [
        'uneventful_notification_dead_letters_total',
        'Notification deliveries moved to dead letter.',
      ],
    ] as const;
    for (const [name, help] of counters) {
      lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} counter`);
      for (const counter of this.counters.values()) {
        if (counter.name === name) {
          lines.push(`${name}${renderLabels(counter.labels)} ${counter.value}`);
        }
      }
    }

    lines.push(
      '# HELP uneventful_http_request_duration_seconds HTTP request duration in seconds.',
      '# TYPE uneventful_http_request_duration_seconds histogram',
    );
    for (const histogram of this.histograms.values()) {
      let cumulative = 0;
      for (const bucket of HISTOGRAM_BUCKETS_SECONDS) {
        cumulative += histogram.buckets.get(bucket) ?? 0;
        lines.push(
          `uneventful_http_request_duration_seconds_bucket${renderLabels(histogram.labels, ['le', String(bucket)])} ${cumulative}`,
        );
      }
      lines.push(
        `uneventful_http_request_duration_seconds_bucket${renderLabels(histogram.labels, ['le', '+Inf'])} ${histogram.count}`,
        `uneventful_http_request_duration_seconds_sum${renderLabels(histogram.labels)} ${histogram.sum}`,
        `uneventful_http_request_duration_seconds_count${renderLabels(histogram.labels)} ${histogram.count}`,
      );
    }

    lines.push(
      '# HELP uneventful_queue_jobs Current BullMQ queue jobs by state.',
      '# TYPE uneventful_queue_jobs gauge',
    );
    for (const [key, count] of this.queueJobs) {
      const [queue, state] = key.split(':') as [MetricQueue, QueueState];
      lines.push(`${'uneventful_queue_jobs'}${renderLabels({ queue, state })} ${count}`);
    }
    lines.push(
      '# HELP uneventful_outbox_pending Current undispatched outbox records.',
      '# TYPE uneventful_outbox_pending gauge',
    );
    for (const [outbox, count] of this.outboxBacklogs) {
      lines.push(`uneventful_outbox_pending${renderLabels({ outbox })} ${count}`);
    }
    lines.push(
      '# HELP uneventful_socket_connections Current authenticated dashboard socket connections.',
      '# TYPE uneventful_socket_connections gauge',
      `uneventful_socket_connections ${this.socketConnections}`,
    );
    return `${lines.join('\n')}\n`;
  }

  private increment(name: string, labels: Record<string, string> = {}): void {
    const key = seriesKey(name, labels);
    const current = this.counters.get(key);
    if (current) {
      current.value += 1;
    } else {
      this.counters.set(key, { name, labels, value: 1 });
    }
  }
}
