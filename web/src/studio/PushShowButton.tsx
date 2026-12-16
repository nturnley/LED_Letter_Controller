import { Loader2, Send } from 'lucide-react';
import { useState } from 'react';
import { compileShow } from '../hardware/wledCompiler';
import { buildWiring, bundleNow, pushShowToController } from '../hardware/pushShow';
import { useHardware } from '../hardware/useHardware';
import { isPrivateIp } from '../state/deviceMemory';
import { useControllerLink } from '../state/autoConnect';
import { useStudio } from '../state/store';
import type { SignModel } from '../state/useSignModel';

type Step = { text: string; state: 'wait' | 'run' | 'ok' | 'fail' };

/** One big button: save the whole show into the controller's memory and make it start on every power-up. */
export function PushShowButton({ model, variant = 'show', onDone }: { model: SignModel; variant?: 'show' | 'wiring' | 'rewire'; onDone?: (ok: boolean) => void }) {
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
      { text: 'Setting the show to start by itself at power-up', state: 'wait' },
      { text: "Matching the controller's outputs and wiring to this sign", state: 'wait' },
    ]);
    try {
      const out = await pushShowToController(show, ip, (t) => mark(0, 'run', t), buildWiring(model, show, bundleNow()));
      mark(0, out.saved ? 'ok' : 'fail', out.stored);
      mark(1, out.boot.ok ? 'ok' : 'fail', out.boot.message);
      const wiringOk = !(out.wiring.startsWith('NOT') || out.wiring === 'Not applied.');
      mark(2, wiringOk ? 'ok' : 'fail', out.wiring);
      onDone?.(out.ok && out.saved && wiringOk);
    } catch (e) {
      mark(0, 'fail', e instanceof Error ? e.message : String(e));
      onDone?.(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={variant === 'rewire' ? 'rounded border border-sky-800 bg-zinc-900 p-2' : 'sticky bottom-0 border-t border-zinc-700 bg-zinc-950/95 p-3 backdrop-blur'} data-testid={variant === 'rewire' ? 'rewire-save' : 'push-show'}>
      <button
        type="button"
        disabled={!can}
        onClick={() => void run()}
        className="flex w-full items-center justify-center gap-2 rounded-lg bg-sky-600 px-4 py-4 text-base font-semibold text-white shadow hover:bg-sky-500 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
      >
        {busy ? <Loader2 size={20} className="animate-spin" /> : <Send size={20} />} {variant === 'rewire' ? 'Save and push to controller' : variant === 'wiring' ? 'Push wiring to controller' : 'Push show to controller'}
      </button>
      <p className="mt-1 text-center text-[11px] text-zinc-400">
        {!hw.connected ? 'Connect to the controller first (Hardware tab → Connect over Wi-Fi).' : variant === 'rewire' ? 'Saves this letter\'s new wiring into the project and sends it to the controller (outputs, project and show).' : variant === 'wiring' ? 'Sends the output layout, LED counts and this project to the controller. The show is re-saved with it, because its segments follow the wiring.' : 'Saves this show to the controller so it plays again after you unplug and re-plug it.'}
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
