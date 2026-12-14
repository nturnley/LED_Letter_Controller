import { Download, X } from 'lucide-react';
import { useMemo } from 'react';
import { COLOR_ORDERS } from '../hardware/profiles';
import { useHardware } from '../hardware/useHardware';
import { cfgFragment, compileShow, ledmapFile, presetsFile } from '../hardware/wledCompiler';
import { useStudio } from '../state/store';
import type { SignModel } from '../state/useSignModel';
import { Button, downloadJson } from './controls';

export function HardwareSetupModal({ model }: { model: SignModel }) {
  const open = useStudio((s) => s.setupModalOpen);
  const set = useStudio((s) => s.set);
  const choreo = useStudio((s) => s.project.choreo);
  const info = useHardware((s) => s.info);
  const show = useMemo(() => compileShow(choreo, model.map, model.profile, info?.leds?.maxseg), [choreo, model.map, model.profile, info?.leds?.maxseg]);
  if (!open) return null;
  const { profile, map } = model;
  const spatial = choreo.steps.find((s) => s.spatial)?.spatial ?? { axis: 'x' as const, reverse: false };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={() => set({ setupModalOpen: false })}>
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-zinc-700 bg-zinc-900 p-5 text-sm shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-start justify-between">
          <div>
            <h2 className="text-base font-semibold">Controller hardware setup</h2>
            <p className="text-xs text-zinc-400">{profile.name}</p>
          </div>
          <Button variant="ghost" onClick={() => set({ setupModalOpen: false })}>
            <X size={16} />
          </Button>
        </div>

        {info?.leds?.count !== undefined && info.leds.count !== map.total && (
          <p className="mb-3 rounded bg-amber-950/70 px-3 py-2 text-xs text-amber-200">
            The controller reports {info.leds.count} LEDs; this project has {map.total}. WLED keeps LED outputs (GPIO pins and lengths) in its config,
            which the serial JSON API cannot change, so set them once as below.
          </p>
        )}

        <h3 className="mb-1 text-xs font-semibold uppercase tracking-wider text-zinc-400">Option 1 · Type these into WLED</h3>
        <p className="mb-2 text-xs text-zinc-400">WLED → Config → LED Preferences → Hardware setup. Add one output per row, in this order:</p>
        <table className="mb-3 w-full text-xs">
          <thead className="text-left text-zinc-400">
            <tr>
              <th className="py-1">Output</th>
              <th>Type</th>
              <th>Colour order</th>
              <th>GPIO</th>
              <th>Start</th>
              <th>Length</th>
            </tr>
          </thead>
          <tbody className="font-mono">
            {map.channels.map((c) => (
              <tr key={c.id} className="border-t border-zinc-800">
                <td className="py-1">CH{c.id}</td>
                <td>WS281x</td>
                <td>{COLOR_ORDERS[profile.colorOrder]}</td>
                <td>{c.gpio}</td>
                <td>{c.start}</td>
                <td className={c.count === 0 ? 'text-zinc-500' : ''}>{c.count === 0 ? '0 (leave out)' : c.count}</td>
              </tr>
            ))}
            <tr className="border-t border-zinc-700 font-sans font-semibold">
              <td className="py-1" colSpan={5}>
                Total
              </td>
              <td className="font-mono">{map.total}</td>
            </tr>
          </tbody>
        </table>
        <ul className="mb-4 list-disc space-y-0.5 pl-5 text-xs text-zinc-300">
          {profile.relay && (
            <li>
              Relay GPIO {profile.relay.pin}, "Invert" on.
            </li>
          )}
          <li>Buttons: GPIO {profile.buttons.join(' and ')} (pushbutton).</li>
          {profile.mic && (
            <li>
              Sound-reactive mic (PDM): SD GPIO {profile.mic.sd}, WS GPIO {profile.mic.ws}.
            </li>
          )}
          <li>
            Power: about {(map.total * profile.ampsPerPixel).toFixed(1)} A at full white on 12 V; set WLED's current limiter to suit your supply.
          </li>
          <li>Keep the serial baud at 115200 (WLED default) for this app.</li>
        </ul>

        <h3 className="mb-1 text-xs font-semibold uppercase tracking-wider text-zinc-400">Option 2 · Restore files</h3>
        <ul className="mb-3 list-disc space-y-0.5 pl-5 text-xs text-zinc-300">
          <li>
            <b>cfg.json</b> holds only the LED outputs, buttons and relay. Over Wi-Fi, POST it to <code>http://&lt;wled-ip&gt;/json/cfg</code> to merge it. Do not upload it
            on the /edit page as is: that replaces the whole config, Wi-Fi settings included.
          </li>
          <li>
            <b>presets.json</b> is the full show; upload on <code>http://&lt;wled-ip&gt;/edit</code> to replace all presets (or use “Push to controller” over USB).
          </li>
          <li>
            <b>ledmap1.json</b> is needed only for spatial sweep steps; upload on /edit.
          </li>
        </ul>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => downloadJson(cfgFragment(profile, map), 'cfg.json')}>
            <Download size={13} /> cfg.json
          </Button>
          <Button onClick={() => downloadJson(presetsFile(show), 'presets.json')}>
            <Download size={13} /> presets.json
          </Button>
          <Button onClick={() => downloadJson(ledmapFile(map, spatial.axis, spatial.reverse), 'ledmap1.json')}>
            <Download size={13} /> ledmap1.json
          </Button>
        </div>
      </div>
    </div>
  );
}
