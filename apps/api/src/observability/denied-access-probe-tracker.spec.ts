import { describe, expect, it, vi } from 'vitest';
import { DeniedAccessProbeTracker } from './denied-access-probe-tracker';

describe('DeniedAccessProbeTracker', () => {
  it('logs repeated probing once per client cooldown without recording the client address', () => {
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const tracker = new DeniedAccessProbeTracker();
    const clientIp = '203.0.113.44';
    const start = Date.now();

    try {
      for (let count = 0; count < 25; count += 1) {
        tracker.record(clientIp, '8e3fc159-04c6-40b0-8552-b287cefed6f0', start + count);
      }

      expect(output).toHaveBeenCalledOnce();
      const log = String(output.mock.calls[0]?.[0]);
      expect(log).toContain('security.denied_access_probe');
      expect(log).toContain('correlationId');
      expect(log).not.toContain(clientIp);

      for (let count = 0; count < 25; count += 1) {
        tracker.record(clientIp, '8e3fc159-04c6-40b0-8552-b287cefed6f0', start + 1_000 + count);
      }
      expect(output).toHaveBeenCalledOnce();
    } finally {
      output.mockRestore();
    }
  });
});
