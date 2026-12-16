import { Wand2 } from 'lucide-react';
import { useState } from 'react';
import { useStudio } from '../state/store';
import type { SignModel } from '../state/useSignModel';
import type { ChoreoStep, SpatialAxis, Vec3 } from '../types';
import { Button, ColorInput, Field, NumberInput, Section, Select, Toggle } from '../ui/controls';
import { candyCane, marquee, spatialWave, typewriter, wordPulse } from './macros';

type Kind = 'typewriter' | 'marquee' | 'words' | 'spatial' | 'candy';

export function MacroPanel({ model }: { model: SignModel }) {
  const choreo = useStudio((s) => s.project.choreo);
  const setChoreo = useStudio((s) => s.setChoreo);
  const set = useStudio((s) => s.set);
  const [kind, setKind] = useState<Kind>('typewriter');
  const [append, setAppend] = useState(false);
  const [color, setColor] = useState<Vec3>([255, 0, 0]);
  const [color2, setColor2] = useState<Vec3>([0, 255, 0]);
  const [stepS, setStepS] = useState(0.6);
  const [order, setOrder] = useState<'reading' | 'reverse' | 'random'>('reading');
  const [ending, setEnding] = useState<'hold' | 'flash'>('flash');
  const [cycles, setCycles] = useState(6);
  const [bOff, setBOff] = useState(false);
  const [style, setStyle] = useState<'strobe' | 'pulse'>('pulse');
  const [axis, setAxis] = useState<SpatialAxis>('x');
  const [reverse, setReverse] = useState(false);
  const [fx, setFx] = useState(3);
  const letters = model.layout.letters;

  const generate = () => {
    let steps: ChoreoStep[] = [];
    if (kind === 'typewriter') {
      steps = typewriter(letters, { order, color, stepS, transitionMs: 150, holdS: 4, ending, flashes: 3, seed: Date.now() & 0xffff });
    } else if (kind === 'marquee') {
      steps = marquee(letters, { colorA: color, colorB: color2, bOff, stepS, cycles, transitionMs: 0 });
    } else if (kind === 'words') {
      steps = wordPulse(letters, { style, color, stepS: Math.max(stepS, 1.5), speed: style === 'pulse' ? 160 : 200, finale: true });
    } else if (kind === 'candy') {
      steps = candyCane({ durationS: Math.max(stepS, 20), reverse });
    } else {
      steps = spatialWave({ axis, reverse, color, background: [0, 0, 0], fx, speed: 120, durationS: Math.max(stepS, 6) });
    }
    setChoreo({ steps: append ? [...choreo.steps, ...steps] : steps });
    set({ selectedStepId: null });
  };

  return (
    <Section title="1-click macros">
      <div className="flex flex-wrap gap-1">
        {(
          [
            ['typewriter', 'Typewriter'],
            ['marquee', 'Marquee'],
            ['words', 'Word pulse'],
            ['spatial', 'Spatial wave'],
            ['candy', 'Candy cane'],
          ] as const
        ).map(([k, label]) => (
          <Button key={k} variant={kind === k ? 'primary' : 'default'} onClick={() => setKind(k)}>
            {label}
          </Button>
        ))}
      </div>
      <Field label="Colour">
        <span className="flex gap-1">
          <ColorInput value={color} onChange={setColor} />
          {kind === 'marquee' && !bOff && <ColorInput value={color2} onChange={setColor2} />}
        </span>
      </Field>
      {kind !== 'spatial' && (
        <Field label={kind === 'words' ? 'Seconds per word' : 'Seconds per step'}>
          <NumberInput value={stepS} step={0.1} min={0.1} max={60} onChange={setStepS} suffix="s" />
        </Field>
      )}
      {kind === 'typewriter' && (
        <>
          <Field label="Order">
            <Select value={order} onChange={setOrder} options={[{ value: 'reading', label: 'Reading order' }, { value: 'reverse', label: 'Reverse' }, { value: 'random', label: 'Random' }]} />
          </Field>
          <Field label="Then">
            <Select value={ending} onChange={setEnding} options={[{ value: 'flash', label: 'Flash 3×, hold' }, { value: 'hold', label: 'Hold' }]} />
          </Field>
        </>
      )}
      {kind === 'marquee' && (
        <>
          <Field label="Cycles">
            <NumberInput value={cycles} min={1} max={60} onChange={setCycles} />
          </Field>
          <Toggle label="Second set off instead of colour 2" checked={bOff} onChange={setBOff} />
        </>
      )}
      {kind === 'words' && (
        <Field label="Style">
          <Select value={style} onChange={setStyle} options={[{ value: 'pulse', label: 'Pulse (Breathe)' }, { value: 'strobe', label: 'Strobe' }]} />
        </Field>
      )}
      {kind === 'spatial' && (
        <>
          <Field label="Direction">
            <Select value={axis} onChange={setAxis} options={[{ value: 'x', label: 'Left → right' }, { value: 'y', label: 'Bottom → top' }, { value: 'radial', label: 'Centre outward' }, { value: 'diag', label: 'Diagonal (slanted bars)' }]} />
          </Field>
          <Toggle label="Reverse direction" checked={reverse} onChange={setReverse} />
          <Field label="WLED effect">
            <Select value={fx} onChange={setFx} options={[{ value: 3, label: 'Wipe' }, { value: 6, label: 'Sweep' }, { value: 9, label: 'Rainbow' }, { value: 15, label: 'Running' }, { value: 28, label: 'Chase' }]} />
          </Field>
          <p className="text-[11px] leading-snug text-amber-200/80">
            Uses real 3D positions through ledmap1.json, which you upload once on WLED's /edit page (Hardware tab → downloads).
          </p>
        </>
      )}
      {kind === 'candy' && (
        <>
          <Toggle label="Slide the other way" checked={reverse} onChange={setReverse} />
          <p className="text-[11px] leading-snug text-zinc-400">Slanted red and white bars that swirl across the whole sign. Pushing the show also sends the red/white palette and the diagonal map to the controller.</p>
        </>
      )}
      <Toggle label="Append to the current show" checked={append} onChange={setAppend} />
      <Button variant="primary" onClick={generate} disabled={!letters.length}>
        <Wand2 size={13} /> Generate {append ? '(append)' : '(replace show)'}
      </Button>
    </Section>
  );
}
