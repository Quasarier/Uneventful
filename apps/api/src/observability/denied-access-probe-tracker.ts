import { Injectable } from '@nestjs/common';
import { isIP } from 'node:net';

const PROBE_WINDOW_MS = 60_000;
const PROBE_THRESHOLD = 20;
const PROBE_LOG_COOLDOWN_MS = 15 * 60_000;
const MAX_TRACKED_CLIENTS = 5_000;

interface ProbeState {
  windowStartedAt: number;
  count: number;
  lastLoggedAt: number;
}

@Injectable()
export class DeniedAccessProbeTracker {
  private readonly clients = new Map<string, ProbeState>();

  record(clientIp: string | undefined, correlationId: string, now = Date.now()): void {
    if (!clientIp || !isIP(clientIp)) return;
    let state = this.clients.get(clientIp);
    if (!state || now - state.windowStartedAt >= PROBE_WINDOW_MS || now < state.windowStartedAt) {
      state = { windowStartedAt: now, count: 0, lastLoggedAt: 0 };
      this.clients.set(clientIp, state);
    }
    state.count += 1;

    if (state.count >= PROBE_THRESHOLD && now - state.lastLoggedAt >= PROBE_LOG_COOLDOWN_MS) {
      state.lastLoggedAt = now;
      process.stdout.write(
        `${JSON.stringify({
          timestamp: new Date(now).toISOString(),
          level: 'warn',
          event: 'security.denied_access_probe',
          correlationId,
          count: state.count,
          threshold: PROBE_THRESHOLD,
          windowSeconds: PROBE_WINDOW_MS / 1_000,
        })}\n`,
      );
    }

    if (this.clients.size > MAX_TRACKED_CLIENTS) {
      for (const [ip, entry] of this.clients) {
        if (now - entry.windowStartedAt > PROBE_LOG_COOLDOWN_MS) this.clients.delete(ip);
        if (this.clients.size <= MAX_TRACKED_CLIENTS) break;
      }
    }
    while (this.clients.size > MAX_TRACKED_CLIENTS) {
      const oldest = this.clients.keys().next().value;
      if (!oldest) break;
      this.clients.delete(oldest);
    }
  }
}
