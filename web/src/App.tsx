import { Cable, Clapperboard, FlaskConical, Focus, Type, Usb } from 'lucide-react';
import { useEffect, useState } from 'react';
import { serialSupported } from './hardware/webSerial';
import { useRemoteLink } from './remote/link';
import { engine } from './sim/engine';
import { useStudio, type Panel } from './state/store';
import { useSignModel } from './state/useSignModel';
import { StudioPanel } from './studio/StudioPanel';
import { TimelineBar } from './studio/TimelineBar';
import { SignViewport } from './three/SignViewport';
import type { LettersManifest } from './types';
import { CalibrationPopover } from './ui/CalibrationPopover';
import { CustomLetterImporter } from './ui/CustomLetterImporter';
import { HardwarePanel } from './ui/HardwarePanel';
import { HardwareSetupModal } from './ui/HardwareSetupModal';
import { SignPanel } from './ui/SignPanel';
import { TestPanel } from './ui/TestPanel';
import { useAutoConnect } from './state/autoConnect';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { WiringPanel } from './ui/WiringPanel';

const TABS: { id: Panel; label: string; icon: typeof Type }[] = [
  { id: 'sign', label: 'Sign', icon: Type },
  { id: 'wiring', label: 'Wiring', icon: Cable },
  { id: 'studio', label: 'Studio', icon: Clapperboard },
  { id: 'hardware', label: 'Hardware', icon: Usb },
  { id: 'test', label: 'Test', icon: FlaskConical },
];

function useManifest() {
  const setManifest = useStudio((s) => s.setManifest);
  useEffect(() => {
    fetch(`${import.meta.env.BASE_URL}assets/letters/letters-manifest.json`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<LettersManifest>;
      })
      .then((m) => setManifest(m))
      .catch((e: unknown) => setManifest(null, `Could not load the letter manifest: ${e instanceof Error ? e.message : String(e)}`));
  }, [setManifest]);
}

export default function App() {
  useManifest();
  const model = useSignModel();
  useRemoteLink(model);
  useAutoConnect();
  const panel = useStudio((s) => s.panel);
  const setPanel = useStudio((s) => s.setPanel);
  const manifestError = useStudio((s) => s.manifestError);
  const choreo = useStudio((s) => s.project.choreo);
  const selectedStepId = useStudio((s) => s.selectedStepId);
  const set = useStudio((s) => s.set);
  const [fitToken, setFitToken] = useState(0);
  const [bannerClosed, setBannerClosed] = useState(false);

  // Keep the software WLED in step with the project; a new set of steps restarts the show.
  const stepKey = choreo.steps.map((s) => s.id).join(',');
  useEffect(() => {
    engine.setShow(model.map, choreo);
    const sel = choreo.steps.findIndex((s) => s.id === selectedStepId);
    if (sel >= 0) engine.showStep(sel);
  }, [model.map, choreo, selectedStepId]);
  useEffect(() => {
    if (!useStudio.getState().selectedStepId && engine.mode === 'show') {
      engine.play(performance.now(), 0);
      set({ playing: true });
    }
  }, [stepKey, set]);

  useEffect(() => {
    engine.onStepChange = (i) => set({ liveStep: i });
    engine.play(performance.now(), 0);
    return () => {
      engine.onStepChange = null;
    };
  }, [set]);

  return (
    <div className="flex h-screen flex-col bg-zinc-950 text-zinc-100">
      {!serialSupported() && !bannerClosed && (
        <div className="flex items-center justify-between bg-amber-900/80 px-4 py-1.5 text-xs text-amber-50">
          <span>
            This browser can't talk to USB serial devices. Everything except direct USB push and live streaming works here; open the app in Chrome or Edge on a
            computer to program the controller over USB.
          </span>
          <button type="button" className="ml-4 underline" onClick={() => setBannerClosed(true)}>
            Dismiss
          </button>
        </div>
      )}
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-zinc-800 px-4">
        <div className="flex items-baseline gap-3">
          <h1 className="text-sm font-semibold tracking-wide">LED Letter Studio</h1>
          <span className="text-[11px] text-zinc-500">3D WLED sign configurator</span>
        </div>
        <span className="text-[11px] text-zinc-500">
          {model.layout.letters.length} letters · {model.map.total} LEDs · {model.profile.name}
        </span>
      </header>
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-[22rem] shrink-0 flex-col border-r border-zinc-800">
          <nav className="flex border-b border-zinc-800">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setPanel(t.id)}
                className={`flex flex-1 items-center justify-center gap-1.5 py-2 text-xs ${panel === t.id ? 'border-b-2 border-sky-500 text-white' : 'text-zinc-400 hover:text-zinc-200'}`}
              >
                <t.icon size={14} /> {t.label}
              </button>
            ))}
          </nav>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {manifestError && <p className="m-3 rounded bg-rose-950 px-2 py-1 text-xs text-rose-200">{manifestError}</p>}
            {panel === 'sign' && <ErrorBoundary label="sign tab"><SignPanel model={model} /></ErrorBoundary>}
            {panel === 'wiring' && <ErrorBoundary label="wiring tab"><WiringPanel model={model} /></ErrorBoundary>}
            {panel === 'studio' && <ErrorBoundary label="studio tab"><StudioPanel model={model} /></ErrorBoundary>}
            {panel === 'hardware' && <ErrorBoundary label="hardware tab"><HardwarePanel model={model} /></ErrorBoundary>}
            {panel === 'test' && <ErrorBoundary label="test tab"><TestPanel model={model} /></ErrorBoundary>}
          </div>
        </aside>
        <main className="relative flex min-w-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1">
            <SignViewport layout={model.layout} map={model.map} profile={model.profile} fitToken={fitToken} />
            <CalibrationPopover model={model} />
            <button
              type="button"
              title="Fit the sign in view"
              onClick={() => setFitToken((t) => t + 1)}
              className="absolute bottom-3 right-3 rounded border border-zinc-700 bg-zinc-900/90 p-1.5 text-zinc-300 hover:text-white"
            >
              <Focus size={16} />
            </button>
          </div>
          <TimelineBar />
        </main>
      </div>
      <HardwareSetupModal model={model} />
      <CustomLetterImporter />
    </div>
  );
}
