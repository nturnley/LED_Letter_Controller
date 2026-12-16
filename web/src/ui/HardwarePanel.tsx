import { Download, FolderOpen, Plug, PlugZap, Power, Radio, Save, Send, Square, Wrench } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { linkBytesPerSec, useHardware } from '../hardware/useHardware';
import { useControllerLink } from '../state/autoConnect';
import { cfgFragment, compileShow, jsonLine, ledmapFile, presetsFile, showCommandLines } from '../hardware/wledCompiler';
import { streamBudget } from '../hardware/tpm2';
import { BAUD_CHOICES, preferredBaud, serialSupported, setPreferredBaud } from '../hardware/webSerial';
import { exportProjectFile, importProjectFile, useStudio } from '../state/store';
import type { SignModel } from '../state/useSignModel';
import { useRemote } from '../remote/link';
import { DriverHelp } from './DriverHelp';
import { HealthBadge } from './HealthBadge';
import { WifiPanel } from './WifiPanel';
import { ActivityLogPanel } from './ActivityLogPanel';
import { Button, downloadBlob, downloadJson, Field, NumberInput, Section, Toggle } from './controls';

export function HardwarePanel({ model }: { model: SignModel }) {
  const hw = useHardware();
  const project = useStudio((s) => s.project);
  const loadProject = useStudio((s) => s.loadProject);
  const set = useStudio((s) => s.set);
  const [startAfter, setStartAfter] = useState(true);
  const [fps, setFps] = useState(30);
  const fileRef = useRef<HTMLInputElement>(null);
  const supported = serialSupported();
  const remote = useRemote();
  const show = useMemo(
    () => compileShow(project.choreo, model.map, model.profile, hw.info?.leds?.maxseg),
    [project.choreo, model.map, model.profile, hw.info?.leds?.maxseg],
  );
  const deviceCount = hw.info?.leds?.count;
  const mismatch = deviceCount !== undefined && deviceCount !== model.map.total;
  const bytesPerSec = linkBytesPerSec();
  const budget = streamBudget(model.map.total, fps, bytesPerSec * 10);
  const remembered = useControllerLink((c) => c.remembered);
  const [ipText, setIpText] = useState('');
  const targetIp = (ipText.trim() || remembered?.ip || '').trim();
  const spatialSteps = project.choreo.steps.filter((s) => s.spatial);
  const slug = project.name.replace(/[^\w-]+/g, '_') || 'sign';

  const push = async () => {
    const items = showCommandLines(show);
    if (startAfter) items.push({ line: jsonLine({ ps: show.playlist.id }), label: 'Starting the show', flash: false });
    await hw.push(items);
  };

  const downloadLedmaps = () => {
    const first = spatialSteps[0]?.spatial ?? { axis: 'x' as const, reverse: false };
    downloadJson(ledmapFile(model.map, first.axis, first.reverse), 'ledmap1.json');
  };

  return (
    <div>
      <Section title="Wi-Fi link (no cable)">
        <p className="text-[11px] text-zinc-400">Drives the controller over your network through the local bridge. This is the normal way to connect.</p>
        <div className="flex flex-wrap items-end gap-1">
          <Field label="Controller address">
            <input
              className="w-40 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs"
              placeholder={remembered?.ip ?? '192.168.x.x'}
              value={ipText}
              onChange={(e) => setIpText(e.target.value)}
              aria-label="Controller address"
            />
          </Field>
          {hw.connected && hw.mode === 'net' ? (
            <Button onClick={() => void hw.disconnect()} disabled={hw.busy}>
              <PlugZap size={13} /> Disconnect
            </Button>
          ) : (
            <Button variant="primary" disabled={!targetIp || hw.busy || hw.connected} onClick={() => void hw.connectNet(targetIp).catch(() => {})} testId="connect-wifi">
              <Plug size={13} /> Connect over Wi-Fi
            </Button>
          )}
        </div>
        {hw.mode === 'net' && <p className="text-[11px] text-emerald-300">Connected over Wi-Fi to {hw.info?.ip ?? targetIp}.</p>}
        {hw.error && hw.mode !== 'usb' && !hw.connected && <p className="text-[11px] text-rose-300">{hw.error}</p>}
      </Section>

      <Section title="USB cable (only for setting up Wi-Fi the first time)">
        {!supported && <p className="text-[11px] text-amber-200">This browser has no Web Serial. Use Chrome or Edge to connect; downloads below still work.</p>}
        <div className="flex flex-wrap gap-1">
          {!hw.connected ? (
            <Button variant="primary" disabled={!supported || hw.busy} onClick={() => void hw.connect()}>
              <Plug size={13} /> Connect
            </Button>
          ) : (
            <>
              <Button onClick={() => void hw.disconnect()} disabled={hw.busy || hw.mode === 'net'}>
                <PlugZap size={13} /> Disconnect
              </Button>
              <Button onClick={() => void hw.refreshInfo()} disabled={hw.busy || hw.streaming}>
                Refresh info
              </Button>
            </>
          )}
          <Button onClick={() => set({ setupModalOpen: true })}>
            <Wrench size={13} /> Hardware setup
          </Button>
        </div>
        {!hw.connected && <details className="text-[11px] text-zinc-500"><summary>USB driver help</summary><DriverHelp /></details>}
        {hw.connected && (
          <div className="rounded bg-zinc-900 p-2 text-[11px] leading-relaxed text-zinc-300">
            <div>
              {hw.mode === 'net' ? 'Wi-Fi' : `${hw.baud} baud`} · WLED {hw.info?.ver ?? '?'} {hw.info?.name ? `· ${hw.info.name}` : ''}
            </div>
            <div>
              Controller LEDs: <b>{deviceCount ?? '?'}</b> · project LEDs: <b>{model.map.total}</b> · max segments: {hw.info?.leds?.maxseg ?? '?'}
            </div>
            {mismatch && (
              <div className="mt-1 text-amber-300">
                LED counts differ. Set the outputs in WLED first.{' '}
                <button type="button" className="underline" onClick={() => set({ setupModalOpen: true })}>
                  Show the numbers
                </button>
              </div>
            )}
          </div>
        )}
        <HealthBadge />
        {hw.error && <p className="rounded bg-rose-950/70 px-2 py-1 text-[11px] text-rose-200">{hw.error}</p>}
      </Section>

      <Section title="Let Claude control this app">
        <Toggle label="Allow Claude to drive this page" checked={remote.enabled} onChange={remote.setEnabled} />
        <p className="text-[11px] text-zinc-500">
          Connects this page to a bridge running on this computer (127.0.0.1) so Claude can run tests, read the serial log and controller readings. It can reopen the USB port you already allowed. It never sees or
          sends Wi-Fi passwords.
        </p>
        {remote.enabled && (
          <p className={`text-[11px] ${remote.status === 'connected' ? 'text-emerald-300' : 'text-zinc-400'}`}>
            {remote.status === 'connected' ? `Connected · ${remote.calls} commands handled` : remote.detail || 'Waiting for the bridge…'}
          </p>
        )}
      </Section>

      <WifiPanel />

      <Section title="Push show to controller">
        <p className="text-[11px] text-zinc-500">
          Saves {show.presets.length} presets ({project.choreo.firstPresetId}–{project.choreo.firstPresetId + show.presets.length - 1}) and playlist {show.playlist.id}, one line at a time.
        </p>
        {show.warnings.map((w) => (
          <p key={w} className="text-[11px] text-amber-300">
            {w}
          </p>
        ))}
        {show.usesLedmap && <p className="text-[11px] text-amber-200/80">Spatial steps need ledmap1.json on the controller (upload it via WLED's /edit page).</p>}
        <Toggle label="Start the playlist when done" checked={startAfter} onChange={setStartAfter} />
        <Field label="Flash settle after each save" hint="Pause after each psave so LittleFS finishes writing">
          <NumberInput value={hw.flashSettleMs} min={75} max={500} step={5} onChange={hw.setFlashSettle} suffix="ms" />
        </Field>
        <div className="flex gap-1">
          <Button variant="primary" disabled={!hw.connected || hw.busy || !show.presets.length} onClick={() => void push()}>
            <Send size={13} /> Push to controller
          </Button>
          {hw.progress && hw.busy && (
            <Button variant="danger" onClick={hw.cancelPush}>
              Cancel
            </Button>
          )}
        </div>
        {hw.progress && (
          <div>
            <div className="h-1.5 overflow-hidden rounded bg-zinc-800">
              <div className="h-full bg-sky-500 transition-all" style={{ width: `${(hw.progress.done / Math.max(hw.progress.total, 1)) * 100}%` }} />
            </div>
            <p className="mt-1 text-[11px] text-zinc-400">{hw.progress.label}…</p>
          </div>
        )}
        <div className="flex flex-wrap gap-1">
          <Button disabled={!hw.connected || hw.busy || hw.streaming} onClick={() => void hw.sendLine(jsonLine({ ps: show.playlist.id }))}>
            Start show
          </Button>
          <Button disabled={!hw.connected || hw.busy || hw.streaming} onClick={() => void hw.sendLine(jsonLine({ on: false }))}>
            <Power size={12} /> All off
          </Button>
        </div>
      </Section>

      <Section title="Live stream to USB LEDs">
        <p className="text-[11px] text-zinc-500">
          Mirrors the 3D preview on the real sign with tpm2 frames.
          {' '}The link speed is fixed while connected. Big signs need a faster one: set the controller to 921600 (hw.baud) and pick the same here, then reconnect.
        </p>
        <Field label="USB speed">
          <select
            className="rounded border border-zinc-700 bg-zinc-800 px-1 py-0.5 text-xs"
            value={preferredBaud()}
            onChange={(e) => { setPreferredBaud(Number(e.target.value)); void hw.reconnect(); }}
          >
            {BAUD_CHOICES.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        </Field>
        <Field label="Frame rate">
          <NumberInput value={fps} min={5} max={60} onChange={setFps} suffix="fps" />
        </Field>
        {!budget.ok && (
          <p className="text-[11px] text-amber-300">
            {model.map.total} LEDs at {fps} fps needs {(budget.needed / 1000).toFixed(0)} kB/s; the link carries about {(budget.available / 1000).toFixed(0)} kB/s. Expect dropped frames, or lower the rate.
          </p>
        )}
        {!hw.streaming ? (
          <Button variant="primary" disabled={!hw.connected || hw.busy} onClick={() => void hw.startStream(model.map.total, Math.max(1, Math.min(fps, Math.floor(bytesPerSec * 0.9 / (model.map.total * 3 + 5)))), undefined, { escalate: false })}>
            <Radio size={13} /> Start live stream
          </Button>
        ) : (
          <Button variant="danger" disabled={hw.busy} onClick={() => void hw.stopStream()}>
            <Square size={13} /> Stop stream ({hw.streamStats.sent} sent, {hw.streamStats.dropped} dropped)
          </Button>
        )}
      </Section>

      <Section title="Files">
        <div className="grid grid-cols-2 gap-1">
          <Button onClick={() => downloadJson(presetsFile(show), 'presets.json')}>
            <Download size={12} /> presets.json
          </Button>
          <Button onClick={() => downloadJson(cfgFragment(model.profile, model.map), 'cfg.json')}>
            <Download size={12} /> cfg.json (LED outputs)
          </Button>
          <Button onClick={downloadLedmaps}>
            <Download size={12} /> ledmap1.json
          </Button>
          <Button
            onClick={() => {
              downloadJson(presetsFile(show), 'presets.json');
              downloadJson(cfgFragment(model.profile, model.map), 'cfg.json');
              downloadLedmaps();
            }}
          >
            <Download size={12} /> All three
          </Button>
        </div>
        <div className="flex gap-1 pt-1">
          <Button onClick={() => void exportProjectFile(project).then((b) => downloadBlob(b, `${slug}.wledsign.json`))}>
            <Save size={12} /> Save project
          </Button>
          <Button onClick={() => fileRef.current?.click()}>
            <FolderOpen size={12} /> Open project
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,.wledsign.json,application/json"
            className="hidden"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              try {
                loadProject(await importProjectFile(await f.text()));
              } catch (err) {
                alert(`Could not open ${f.name}: ${err instanceof Error ? err.message : String(err)}`);
              }
            }}
          />
        </div>
        <p className="text-[11px] text-zinc-500">The project autosaves in this browser.</p>
      </Section>

      <Section title="Activity log">
        <ActivityLogPanel />
      </Section>

      <Section title="Serial log">
        <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-all rounded bg-black/50 p-1.5 font-mono text-[10px] text-zinc-400">
          {hw.log.length ? hw.log.join('\n') : 'Nothing yet.'}
        </pre>
      </Section>
    </div>
  );
}
