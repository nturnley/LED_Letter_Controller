import { Plus, Trash2 } from 'lucide-react';
import { useStudio } from '../state/store';
import type { SignModel } from '../state/useSignModel';
import type { LayoutMode } from '../types';
import { Button, Field, NumberInput, Section, Select, Toggle } from './controls';

const MODES: { value: LayoutMode; label: string }[] = [
  { value: 'straight', label: 'Straight' },
  { value: 'multirow', label: 'Multi-row' },
  { value: 'arc', label: 'Arc / hang' },
];

export function SignPanel({ model }: { model: SignModel }) {
  const project = useStudio((s) => s.project);
  const manifest = useStudio((s) => s.manifest);
  const setLines = useStudio((s) => s.setLines);
  const setLayout = useStudio((s) => s.setLayout);
  const update = useStudio((s) => s.update);
  const removeCustom = useStudio((s) => s.removeCustomLetter);
  const set = useStudio((s) => s.set);
  const L = project.layout;
  const total = model.map.total;
  const available = [...Object.keys(manifest?.letters ?? {}), ...Object.keys(project.customLetters)];

  return (
    <div>
      <Section title="Sign text">
        <Field label="Project">
          <input
            className="w-44 rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-xs"
            value={project.name}
            onChange={(e) => update((p) => ({ ...p, name: e.target.value }))}
          />
        </Field>
        {project.lines.map((line, i) => (
          <div key={i} className="flex items-center gap-1">
            <span className="w-10 text-[10px] text-zinc-500">Line {i + 1}</span>
            <input
              className="flex-1 rounded border border-zinc-700 bg-zinc-900 px-1.5 py-1 font-mono text-sm tracking-wider uppercase"
              value={line}
              onChange={(e) => setLines(project.lines.map((l, k) => (k === i ? e.target.value.toUpperCase() : l)))}
            />
            <Button variant="ghost" title="Remove line" disabled={project.lines.length < 2} onClick={() => setLines(project.lines.filter((_, k) => k !== i))}>
              <Trash2 size={13} />
            </Button>
          </div>
        ))}
        <Button onClick={() => setLines([...project.lines, ''])}>
          <Plus size={13} /> Add line
        </Button>
        <p className="text-[11px] text-zinc-500">
          {model.layout.letters.length} letters · {total} LEDs · {(total * model.profile.ampsPerPixel).toFixed(1)} A at full white (12 V)
        </p>
        {model.layout.missing.length > 0 && (
          <p className="rounded bg-amber-950/60 px-2 py-1 text-[11px] text-amber-200">
            No model for: {model.layout.missing.map((c) => `"${c}"`).join(' ')}. Import a custom letter to use them.
          </p>
        )}
        <p className="text-[10px] leading-snug text-zinc-500">Available: {available.join(' ')}</p>
      </Section>

      <Section title="Layout">
        <div className="flex gap-1">
          {MODES.map((m) => (
            <Button key={m.value} variant={L.mode === m.value ? 'primary' : 'default'} onClick={() => setLayout({ mode: m.value })}>
              {m.label}
            </Button>
          ))}
        </div>
        <Field label="Letter spacing">
          <NumberInput value={L.letterSpacingMm} onChange={(v) => setLayout({ letterSpacingMm: v })} min={-200} max={1000} suffix="mm" />
        </Field>
        <Field label="Word spacing">
          <NumberInput value={L.wordSpacingMm} onChange={(v) => setLayout({ wordSpacingMm: v })} min={0} max={3000} suffix="mm" />
        </Field>
        {L.mode !== 'straight' && (
          <Field label="Line spacing">
            <NumberInput value={L.lineSpacingMm} onChange={(v) => setLayout({ lineSpacingMm: v })} min={-300} max={3000} suffix="mm" />
          </Field>
        )}
        {L.mode === 'arc' && (
          <>
            <Field label="Curve">
              <Select
                value={L.arcShape}
                onChange={(v) => setLayout({ arcShape: v })}
                options={[
                  { value: 'catenary', label: 'Catenary hang (sag)' },
                  { value: 'circle', label: 'Circular arc (radius)' },
                ]}
              />
            </Field>
            {L.arcShape === 'catenary' ? (
              <Field label="Sag depth" hint="How far the middle of each line hangs below its ends">
                <NumberInput value={L.sagMm} onChange={(v) => setLayout({ sagMm: v })} min={0} max={5000} step={10} suffix="mm" />
              </Field>
            ) : (
              <Field label="Radius" hint="Positive arches up, negative smiles down">
                <NumberInput value={L.radiusMm} onChange={(v) => setLayout({ radiusMm: v })} min={-100000} max={100000} step={100} suffix="mm" />
              </Field>
            )}
            <Toggle label="Tilt letters along the curve" checked={L.followCurve} onChange={(v) => setLayout({ followCurve: v })} />
          </>
        )}
      </Section>

      <Section title="Scale reference">
        <Toggle label="Show fence posts" checked={L.backdrop.enabled} onChange={(v) => setLayout({ backdrop: { ...L.backdrop, enabled: v } })} />
        {L.backdrop.enabled && (
          <>
            <Field label="Post spacing">
              <NumberInput value={L.backdrop.postSpacingFt} onChange={(v) => setLayout({ backdrop: { ...L.backdrop, postSpacingFt: v } })} min={1} max={40} step={0.5} suffix={`ft (${Math.round(L.backdrop.postSpacingFt * 304.8)} mm)`} />
            </Field>
            <Field label="Post height">
              <NumberInput value={L.backdrop.postHeightFt} onChange={(v) => setLayout({ backdrop: { ...L.backdrop, postHeightFt: v } })} min={1} max={30} step={0.5} suffix={`ft (${Math.round(L.backdrop.postHeightFt * 304.8)} mm)`} />
            </Field>
            <Field label="Gap behind letters">
              <NumberInput value={L.backdrop.depthMm} onChange={(v) => setLayout({ backdrop: { ...L.backdrop, depthMm: v } })} min={0} max={3000} suffix="mm" />
            </Field>
          </>
        )}
      </Section>

      <Section title="Custom letters" right={<Button onClick={() => set({ importerOpen: true })}><Plus size={13} /> Import</Button>}>
        {Object.values(project.customLetters).length === 0 ? (
          <p className="text-[11px] text-zinc-500">Bring your own .stl or .glb and place LEDs on it in the browser.</p>
        ) : (
          Object.values(project.customLetters).map((c) => (
            <div key={c.char} className="flex items-center justify-between text-xs">
              <span>
                <span className="mr-2 rounded bg-zinc-800 px-1.5 font-mono">{c.char}</span>
                {c.label} · {c.leds.length} LEDs
              </span>
              <Button variant="ghost" title="Remove" onClick={() => removeCustom(c.char)}>
                <Trash2 size={13} />
              </Button>
            </div>
          ))
        )}
      </Section>
    </div>
  );
}
