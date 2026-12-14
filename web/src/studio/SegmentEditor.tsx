import { EFFECTS, PALETTES } from '../sim/effects';
import type { SegmentState, Vec3 } from '../types';
import { ColorInput, Field, Select, Slider, Toggle } from '../ui/controls';

export function SegmentEditor({ state, onChange }: { state: SegmentState; onChange: (s: SegmentState) => void }) {
  const patch = (p: Partial<SegmentState>) => onChange({ ...state, ...p });
  const setCol = (k: 0 | 1 | 2, c: Vec3) => {
    const col = [...state.col] as SegmentState['col'];
    col[k] = c;
    patch({ col });
  };
  const fxKnown = EFFECTS.some((e) => e.id === state.fx);
  return (
    <div className="space-y-1.5 rounded border border-zinc-800 bg-zinc-900/50 p-2">
      <Toggle label="On" checked={state.on} onChange={(on) => patch({ on })} />
      <Field label="Brightness">
        <Slider value={state.bri} onChange={(bri) => patch({ bri })} />
      </Field>
      <Field label="Colours (1 / 2 / 3)">
        <span className="flex gap-1">
          <ColorInput title="Primary" value={state.col[0]} onChange={(c) => setCol(0, c)} />
          <ColorInput title="Secondary (background)" value={state.col[1]} onChange={(c) => setCol(1, c)} />
          <ColorInput title="Tertiary" value={state.col[2]} onChange={(c) => setCol(2, c)} />
        </span>
      </Field>
      <Field label="Effect">
        <span className="flex items-center gap-1">
          <Select
            width="w-32"
            value={fxKnown ? state.fx : -1}
            onChange={(fx) => fx >= 0 && patch({ fx })}
            options={[...EFFECTS.map((e) => ({ value: e.id, label: `${e.id} · ${e.name}` })), ...(fxKnown ? [] : [{ value: -1, label: `${state.fx} · custom` }])]}
          />
          <input
            type="number"
            title="Any WLED effect ID (the preview shows unknown IDs as solid)"
            className="w-12 rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-right text-xs"
            value={state.fx}
            min={0}
            max={255}
            onChange={(e) => Number.isFinite(e.target.valueAsNumber) && patch({ fx: Math.max(0, Math.min(255, Math.round(e.target.valueAsNumber))) })}
          />
        </span>
      </Field>
      <Field label="Speed (sx)">
        <Slider value={state.sx} onChange={(sx) => patch({ sx })} />
      </Field>
      <Field label="Intensity (ix)">
        <Slider value={state.ix} onChange={(ix) => patch({ ix })} />
      </Field>
      <Field label="Palette">
        <Select width="w-32" value={state.pal} onChange={(pal) => patch({ pal })} options={PALETTES.map((p) => ({ value: p.id, label: `${p.id} · ${p.name}` }))} />
      </Field>
      <div className="flex gap-4">
        <Toggle label="Reverse" checked={state.rev} onChange={(rev) => patch({ rev })} />
        <Toggle label="Mirror" checked={state.mi} onChange={(mi) => patch({ mi })} />
      </div>
    </div>
  );
}
