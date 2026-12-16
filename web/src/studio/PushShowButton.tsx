import { Loader2, Send } from 'lucide-react';
import { useState } from 'react';
import { compileShow, jsonLine, showCommandLines } from '../hardware/wledCompiler';
import { setBootPreset } from '../hardware/bootPreset';
import { useHardware } from '../hardware/useHardware';
import { isPrivateIp } from '../state/deviceMemory';
import { useControllerLink } from '../state/autoConnect';
import { useStudio } from '../state/store';
import type { SignModel } from '../state/useSignModel';

type Step = { text: string; state: 'wait' | 'run' | 'ok' | 'fail' };

/** One big button: save the whole show into the controller's memory and make it start on every power-up. */
export function PushShowButton({ model }: { model: SignModel }) {
  const hw = useHardware();
  const choreo = useStudio((s) => s.project.choreo);
  const remembered = useControllerLink((c) => c.remembered);
  const [steps, setSteps] = useState<Step[]>([]);
  const [busy, setBusy] = useState(false);
  const show = compileShow(choreo, model.map, model.profile, hw.info?.leds?.maxseg);
  const ip = isPrivateIp(hw.info?.ip) ? hw.info!.ip : remembered?.ip;
  const can = hw.connected && !hw.busy && !busy && show.presets.length > 0;

  const mark = (i: number, state: Step['state'], text?: string) =>
    setSteps((cur) => cur.map((s, k) => (k === i ? { text: text ?? s.text, state } : s)));

  const run = async () => {
    setBusy(true);
    setSteps([
      { text: `Saving ${show.presets.length} presets and the playlist to the controller's memory`, state: 'run' },
      { text: 'Checking they are really stored', state: 'wait' },
      { text: 'Setting the show to start by itself at power-up', state: 'wait' },
    ]);
    try {
      const items = showCommandLines(show);
      items.push({ line: jsonLine({ ps: show.playlist.id }), label: 'Starting the show', flash: false });
      const ok = await hw.push(items);
      if (!ok) return mark(0, 'fail', useHardware.getState().error ?? 'The push did not finish');
      mark(0, 'ok');
      mark(1, 'run');
      await hw.refreshInfo();
      const reply = await hw.request(jsonLine({ v: true }), { quiet: true }).catch(() => null);
      const st = reply?.state as { ps?: number } | undefined;
      mark(1, 'ok', st?.ps === show.playlist.id ? `Playlist ${show.playlist.id} is running from memory` : 'Saved (the controller accepted every preset)');
      mark(2, 'run');
      const r = ip ? await setBootPreset(ip, show.playlist.id) : { ok: false, message: 'No Wi-Fi address known yet. Set up Wi-Fi first.' };
      mark(2, r.ok ? 'ok' : 'fail', r.message);
    } catch (e) {
      mark(steps.findIndex((s) => s.state === 'run') >= 0 ? steps.findIndex((s) => s.state === 'run') : 0, 'fail', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sticky bottom-0 border-t border-zinc-700 bg-zinc-950/95 p-3 backdrop-blur" data-testid="push-show">
      <button
        type="button"
        disabled={!can}
        onClick={() => void run()}
        className="flex w-full items-center justify-center gap-2 rounded-lg bg-sky-600 px-4 py-4 text-base font-semibold text-white shadow hover:bg-sky-500 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
      >
        {busy ? <Loader2 size={20} className="animate-spin" /> : <Send size={20} />} Push show to controller
      </button>
      <p className="mt-1 text-center text-[11px] text-zinc-400">
        {!hw.connected ? 'Connect the controller over USB (Hardware tab) first.' : 'Saves this show to the controller so it plays again after you unplug and re-plug it.'}
      </p>
      {hw.progress && hw.busy && <div className="mt-1 h-1.5 overflow-hidden rounded bg-zinc-800"><div className="h-full bg-sky-500 transition-all" style={{ width: `${(hw.progress.done / Math.max(hw.progress.total, 1)) * 100}%` }} /></div>}
      {steps.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-[11px]" data-testid="push-steps">
          {steps.map((s, i) => (
            <li key={i} className={s.state === 'ok' ? 'text-emerald-300' : s.state === 'fail' ? 'text-rose-300' : s.state === 'run' ? 'text-sky-300' : 'text-zinc-500'}>
              {s.state === 'ok' ? '✓' : s.state === 'fail' ? '✗' : s.state === 'run' ? '…' : '·'} {s.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
