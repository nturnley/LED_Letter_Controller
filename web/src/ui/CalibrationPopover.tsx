import { FlipHorizontal2, Move, RotateCcw, X } from 'lucide-react';
import { useEffect } from 'react';
import { defaultOverride } from '../sign/layout';
import { engine } from '../sim/engine';
import { useStudio } from '../state/store';
import type { SignModel } from '../state/useSignModel';
import { Button, Field, NumberInput, Toggle } from './controls';

export function CalibrationPopover({ model }: { model: SignModel }) {
  const id = useStudio((s) => s.selectedLetterId);
  const override = useStudio((s) => (id ? s.project.overrides[id] : undefined)) ?? defaultOverride();
  const setOverride = useStudio((s) => s.setOverride);
  const resetOverride = useStudio((s) => s.resetOverride);
  const selectLetter = useStudio((s) => s.selectLetter);
  const editLeds = useStudio((s) => s.editLeds);
  const showGizmo = useStudio((s) => s.showGizmo);
  const set = useStudio((s) => s.set);
  const letter = model.layout.letters.find((l) => l.id === id);
  useEffect(() => {
    engine.highlightLetter = letter ? letter.id : null;
  }, [letter]);
  if (!id || !letter) return null;
  const n = letter.def.leds.length;
  const range = model.map.letterRanges[id];
  const channel = model.map.channels.find((c) => c.letterIds.includes(id));
  const edited = Object.keys(override.ledPositions).length;

  return (
    <div className="absolute right-3 top-3 z-10 w-72 rounded-lg border border-zinc-700 bg-zinc-900/95 p-3 text-xs shadow-xl backdrop-blur">
      <div className="mb-2 flex items-start justify-between">
        <div>
          <div className="text-sm font-semibold">
            Letter <span className="font-mono">{letter.char}</span> <span className="text-zinc-500">· line {letter.line + 1}</span>
          </div>
          <div className="text-[11px] text-zinc-400">
            {n} LEDs · {channel ? `CH${channel.id} (GPIO ${channel.gpio})` : 'unassigned'}
            {range ? ` · pixels ${range.start}–${range.stop - 1}` : ''}
          </div>
        </div>
        <Button variant="ghost" onClick={() => selectLetter(null)} title="Close">
          <X size={14} />
        </Button>
      </div>
      <div className="space-y-2">
        <Field label="Wiring starts at LED" hint="Manifest index of the first pixel on this letter's string (map #k = index k-1)">
          <NumberInput value={override.entryIndex} min={0} max={n - 1} onChange={(v) => setOverride(id, { entryIndex: v })} suffix={`map #${override.entryIndex + 1}`} />
        </Field>
        <Field label="Direction">
          <Button onClick={() => setOverride(id, { reversed: !override.reversed })}>
            <FlipHorizontal2 size={13} /> {override.reversed ? 'Reversed' : 'As mapped'}
          </Button>
        </Field>
        <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 pt-1">
          <Field label="X">
            <NumberInput width="w-16" value={override.dx} onChange={(v) => setOverride(id, { dx: v })} suffix="mm" />
          </Field>
          <Field label="Y">
            <NumberInput width="w-16" value={override.dy} onChange={(v) => setOverride(id, { dy: v })} suffix="mm" />
          </Field>
          <Field label="Z">
            <NumberInput width="w-16" value={override.dz} onChange={(v) => setOverride(id, { dz: v })} suffix="mm" />
          </Field>
          <Field label="Rot">
            <NumberInput width="w-16" value={override.rotZDeg} step={0.5} onChange={(v) => setOverride(id, { rotZDeg: v })} suffix="°" />
          </Field>
        </div>
        <Toggle label="Move with gizmo" checked={showGizmo} onChange={(v) => set({ showGizmo: v })} />
        <Toggle label="Drag LED nodes (edit mode)" checked={editLeds} onChange={(v) => set({ editLeds: v })} />
        {editLeds && (
          <p className="flex items-center gap-1 text-[11px] text-sky-300">
            <Move size={12} /> Drag this letter's LEDs in the 3D view.
          </p>
        )}
        <div className="flex flex-wrap gap-1 pt-1">
          {edited > 0 && (
            <Button onClick={() => setOverride(id, { ledPositions: {} })}>
              <RotateCcw size={12} /> Reset {edited} moved LED{edited > 1 ? 's' : ''}
            </Button>
          )}
          <Button variant="danger" onClick={() => resetOverride(id)}>
            <RotateCcw size={12} /> Reset letter
          </Button>
        </div>
      </div>
    </div>
  );
}
