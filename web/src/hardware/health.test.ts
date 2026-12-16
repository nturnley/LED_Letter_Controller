import { describe, expect, it } from 'vitest';
import { HealthTracker, MAX_RECOVERIES, RECOVERY_WINDOW_MS } from './health';

describe('controller health', () => {
  it('is ok after an answer, slow after one miss and unresponsive after two', () => {
    const h = new HealthTracker();
    h.record({ ok: true, live: true, uptime: 10 }, true, 0);
    expect(h.status).toBe('ok');
    h.record({ ok: false }, true, 1);
    expect(h.status).toBe('slow');
    expect(h.needsRecovery()).toBe(false);
    const ev = h.record({ ok: false }, true, 2);
    expect(h.status).toBe('unresponsive');
    expect(h.needsRecovery()).toBe(true);
    expect(ev).toEqual([{ kind: 'lost' }]);
  });

  it('flags a controller that answers but has left realtime mode while we stream', () => {
    const h = new HealthTracker();
    h.record({ ok: true, live: true, uptime: 5 }, true, 0);
    h.record({ ok: true, live: false, uptime: 11 }, true, 1);
    expect(h.status).toBe('slow');
    h.record({ ok: true, live: false, uptime: 17 }, true, 2);
    expect(h.status).toBe('not-realtime');
    expect(h.needsRecovery()).toBe(true);
    const ev = h.record({ ok: true, live: true, uptime: 23 }, true, 3);
    expect(h.status).toBe('ok');
    expect(ev).toContainEqual({ kind: 'recovered' });
  });

  it('does not complain about realtime when nothing is being streamed', () => {
    const h = new HealthTracker();
    h.record({ ok: true, live: false, uptime: 5 }, false, 0);
    h.record({ ok: true, live: false, uptime: 11 }, false, 1);
    expect(h.status).toBe('ok');
  });

  it('detects an unexpected restart from the uptime going backwards', () => {
    const h = new HealthTracker();
    h.record({ ok: true, uptime: 300 }, false, 0);
    const ev = h.record({ ok: true, uptime: 4 }, false, 1);
    expect(ev).toEqual([{ kind: 'restarted', from: 300, to: 4 }]);
    expect(h.restarts).toBe(1);
    // normal growth, and small jitter, are not restarts
    expect(h.record({ ok: true, uptime: 10 }, false, 2)).toEqual([]);
    expect(h.record({ ok: true, uptime: 9 }, false, 3)).toEqual([]);
  });

  it('limits automatic recoveries to a few per window', () => {
    const h = new HealthTracker();
    for (let i = 0; i < MAX_RECOVERIES; i++) {
      expect(h.canAttemptRecovery(i)).toBe(true);
      h.noteRecoveryAttempt(i);
    }
    expect(h.canAttemptRecovery(10)).toBe(false);
    expect(h.canAttemptRecovery(RECOVERY_WINDOW_MS + 5)).toBe(true);
  });
});
