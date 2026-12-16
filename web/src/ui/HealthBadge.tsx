import { RotateCcw } from 'lucide-react';
import { useHardware } from '../hardware/useHardware';
import type { HealthStatus } from '../hardware/health';
import { Button, Toggle } from './controls';

const LOOK: Record<HealthStatus, { dot: string; text: string }> = {
  unknown: { dot: 'bg-zinc-500', text: 'Checking the controller…' },
  ok: { dot: 'bg-emerald-400', text: 'Controller responding' },
  slow: { dot: 'bg-amber-400', text: 'Controller slow to answer' },
  'not-realtime': { dot: 'bg-rose-500', text: 'Controller is ignoring the stream' },
  unresponsive: { dot: 'bg-rose-500', text: 'Controller not responding' },
  disconnected: { dot: 'bg-zinc-600', text: 'Not connected' },
};

/** Live controller health, with a manual recover button and the auto-recover switch. */
export function HealthBadge({ compact = false }: { compact?: boolean }) {
  const hw = useHardware();
  const h = hw.health;
  if (!hw.connected) return null;
  const look = LOOK[h.status];
  const bad = h.status === 'not-realtime' || h.status === 'unresponsive';
  return (
    <div className={`rounded border px-2 py-1 text-[11px] ${bad ? 'border-rose-800 bg-rose-950/60' : 'border-zinc-800 bg-zinc-900'}`}>
      <div className="flex items-center gap-1.5">
        <span className={`h-2 w-2 rounded-full ${look.dot} ${h.recovering ? 'animate-pulse' : ''}`} />
        <span className="text-zinc-200">{h.recovering ? 'Recovering the controller…' : look.text}</span>
        {!compact && (
          <span className="ml-auto text-zinc-500">
            {h.okProbes} ok · {h.failedProbes} missed{h.restarts ? ` · ${h.restarts} restart${h.restarts === 1 ? '' : 's'}` : ''}
          </span>
        )}
      </div>
      {bad && !h.recovering && <p className="mt-1 text-rose-200">{h.reason}</p>}
      {h.restarts > 0 && <p className="mt-1 text-amber-300">It restarted by itself {h.restarts}×. That usually means the power supply sagged.</p>}
      {!compact && (
        <div className="mt-1 flex items-center justify-between gap-2">
          <Toggle label="Recover automatically" checked={hw.autoRecover} onChange={hw.setAutoRecover} />
          <Button disabled={h.recovering || hw.busy} onClick={() => void hw.recover()} title="Reopens the USB port, which resets most ESP32 boards, then resumes streaming">
            <RotateCcw size={12} /> Recover
          </Button>
        </div>
      )}
    </div>
  );
}
