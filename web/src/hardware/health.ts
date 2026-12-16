/**
 * Decides whether the controller is alive, from periodic probes (a `{"v":true}` request over serial).
 * Pure logic: the store feeds it results and acts on what it says.
 */
export type HealthStatus = 'unknown' | 'ok' | 'slow' | 'not-realtime' | 'unresponsive' | 'disconnected';

export interface HealthSample {
  /** The controller answered the probe in time. */
  ok: boolean;
  /** WLED's own report that it is receiving realtime (tpm2) data. */
  live?: boolean;
  /** Seconds since the controller booted. */
  uptime?: number;
}

export type HealthEvent = { kind: 'restarted'; from: number; to: number } | { kind: 'recovered' } | { kind: 'lost' };

export const MAX_RECOVERIES = 3;
export const RECOVERY_WINDOW_MS = 10 * 60 * 1000;

export class HealthTracker {
  status: HealthStatus = 'unknown';
  reason = '';
  /** Consecutive probes with no answer. */
  failures = 0;
  /** Consecutive answers that said "not receiving realtime" while we were streaming. */
  notLive = 0;
  /** Times the uptime went backwards, i.e. the controller restarted on its own. */
  restarts = 0;
  okProbes = 0;
  failedProbes = 0;
  lastUptime: number | null = null;
  lastOkAt = 0;
  private recoveryTimes: number[] = [];

  /** Feed one probe result. `streaming` is whether tpm2 frames were being sent when it ran. */
  record(s: HealthSample, streaming: boolean, now: number): HealthEvent[] {
    const events: HealthEvent[] = [];
    const before = this.status;
    if (!s.ok) {
      this.failures++;
      this.failedProbes++;
      this.notLive = 0;
      this.status = this.failures >= 2 ? 'unresponsive' : 'slow';
      this.reason =
        this.failures >= 2
          ? 'No answer to the last probes. The controller is hung, unplugged, or lost power.'
          : 'The last probe was not answered; checking again.';
      if (this.failures === 2) events.push({ kind: 'lost' });
      return events;
    }
    this.okProbes++;
    this.failures = 0;
    this.lastOkAt = now;
    if (s.uptime !== undefined) {
      if (this.lastUptime !== null && s.uptime + 2 < this.lastUptime) {
        this.restarts++;
        events.push({ kind: 'restarted', from: this.lastUptime, to: s.uptime });
      }
      this.lastUptime = s.uptime;
    }
    if (streaming && s.live === false) {
      this.notLive++;
      this.status = this.notLive >= 2 ? 'not-realtime' : 'slow';
      this.reason = this.notLive >= 2 ? 'The controller answers but has stopped using the streamed frames.' : 'Controller answered but is not in realtime mode yet.';
    } else {
      this.notLive = 0;
      this.status = 'ok';
      this.reason = '';
      if (before === 'unresponsive' || before === 'not-realtime') events.push({ kind: 'recovered' });
    }
    return events;
  }

  /** True when waiting longer will not help and the port should be reopened. */
  needsRecovery(): boolean {
    return this.status === 'unresponsive' || this.status === 'not-realtime';
  }

  canAttemptRecovery(now: number): boolean {
    this.recoveryTimes = this.recoveryTimes.filter((t) => now - t < RECOVERY_WINDOW_MS);
    return this.recoveryTimes.length < MAX_RECOVERIES;
  }

  noteRecoveryAttempt(now: number): void {
    this.recoveryTimes.push(now);
  }

  get recoveries(): number {
    return this.recoveryTimes.length;
  }

  disconnected(): void {
    this.status = 'disconnected';
    this.reason = 'USB port closed';
    this.failures = 0;
    this.notLive = 0;
    this.lastUptime = null;
  }

  forget(): void {
    this.status = 'unknown';
    this.reason = '';
    this.failures = 0;
    this.notLive = 0;
    this.lastUptime = null;
  }
}
