import { PushShowButton } from '../studio/PushShowButton';
import { RewireSection } from './RewireSection';
import { GripVertical, Shuffle } from 'lucide-react';
import { useState } from 'react';
import { COLOR_ORDERS } from '../hardware/profiles';
import { autoAssignChannels } from '../sign/layout';
import { engine } from '../sim/engine';
import { useStudio } from '../state/store';
import type { SignModel } from '../state/useSignModel';
import type { ChannelConfig } from '../types';
import { CHANNEL_COLORS } from '../three/WiringOverlay';
import { Button, Field, NumberInput, Section, Select, Toggle } from './controls';

export function WiringPanel({ model }: { model: SignModel }) {
  const project = useStudio((s) => s.project);
  const update = useStudio((s) => s.update);
  const setChannels = useStudio((s) => s.setChannels);
  const showWiring = useStudio((s) => s.showWiring);
  const showGizmo = useStudio((s) => s.showGizmo);
  const selected = useStudio((s) => s.selectedLetterId);
  const selectLetter = useStudio((s) => s.selectLetter);
  const set = useStudio((s) => s.set);
  const [testPattern, setTestPattern] = useState(engine.mode === 'wiring');
  const { map, profile, layout } = model;
  const byId = new Map(layout.letters.map((l) => [l.id, l]));
  const channels: ChannelConfig[] = map.channels.map((c) => ({ id: c.id, gpio: c.gpio, letterIds: [...c.letterIds] }));

  const move = (letterId: string, toChannel: number, beforeId: string | null) => {
    const next = channels.map((c) => ({ ...c, letterIds: c.letterIds.filter((id) => id !== letterId) }));
    const target = next.find((c) => c.id === toChannel);
    if (!target) return;
    const at = beforeId ? target.letterIds.indexOf(beforeId) : -1;
    if (at < 0) target.letterIds.push(letterId);
    else target.letterIds.splice(at, 0, letterId);
    setChannels(next);
  };

  return (
    <div>
      <RewireSection model={model} />

      <Section title="Controller">
        <Field label="Profile">
          <Select
            width="w-48"
            value={project.hardwareProfileId}
            onChange={(v) => update((p) => ({ ...p, hardwareProfileId: v }))}
            options={[
              { value: 'gledopto-elite-4ch', label: 'GLEDOPTO Elite 4-ch' },
              { value: 'generic-esp32', label: 'Generic ESP32 (1-8 outputs)' },
            ]}
          />
        </Field>
        {project.hardwareProfileId === 'generic-esp32' && (
          <Field label="Outputs">
            <NumberInput value={project.genericChannelCount} min={1} max={8} onChange={(v) => update((p) => ({ ...p, genericChannelCount: v }))} />
          </Field>
        )}
        <Field label="Colour order" hint="Byte order your pixels expect (Wally's WS2811 strings are usually RGB)">
          <Select
            width="w-24"
            value={project.colorOrder}
            onChange={(v) => update((p) => ({ ...p, colorOrder: v }))}
            options={COLOR_ORDERS.map((n, i) => ({ value: i, label: n }))}
          />
        </Field>
        <p className="text-[11px] leading-snug text-zinc-500">
          {profile.name}: outputs on GPIO {profile.gpios.join(', ')}
          {profile.relay ? `; relay GPIO ${profile.relay.pin} (inverted)` : ''}; buttons GPIO {profile.buttons.join(', ')}
          {profile.mic ? `; mic SD ${profile.mic.sd} / WS ${profile.mic.ws}` : ''}.
        </p>
      </Section>

      <Section title="View">
        <Toggle label="Visual wiring overlay" checked={showWiring} onChange={(v) => set({ showWiring: v })} />
        <Toggle label="Move gizmo on selected letter" checked={showGizmo} onChange={(v) => set({ showGizmo: v })} />
        <Toggle
          label="Wiring test pattern (start green → end blue)"
          checked={testPattern}
          onChange={(v) => {
            setTestPattern(v);
            if (v) engine.mode = 'wiring';
            else engine.play(performance.now(), 0);
          }}
        />
      </Section>

      <Section
        title="Channels & daisy chain"
        right={
          <Button title="Spread letters over the outputs in reading order" onClick={() => setChannels(autoAssignChannels(layout.letters, profile.gpios))}>
            <Shuffle size={13} /> Auto
          </Button>
        }
      >
        <p className="text-[11px] text-zinc-500">Drag letters to reorder the chain or move them to another output. WLED numbers pixels CH1 first, then CH2, and so on.</p>
        {map.channels.map((c) => {
          const color = CHANNEL_COLORS[(c.id - 1) % CHANNEL_COLORS.length];
          const amps = c.count * profile.ampsPerPixel;
          return (
            <div
              key={c.id}
              className="rounded border border-zinc-800 bg-zinc-900/60 p-1.5"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const id = e.dataTransfer.getData('text/plain');
                if (id) move(id, c.id, null);
              }}
            >
              <div className="mb-1 flex items-center justify-between text-[11px]">
                <span className="font-semibold" style={{ color }}>
                  CH{c.id} · GPIO {c.gpio}
                </span>
                <span className="tabular-nums text-zinc-400">
                  {c.count} px · pixels {c.count ? `${c.start}–${c.start + c.count - 1}` : '—'} · {amps.toFixed(1)} A
                </span>
              </div>
              <div className="flex min-h-7 flex-wrap gap-1">
                {c.letterIds.map((id, k) => {
                  const l = byId.get(id);
                  if (!l) return null;
                  const isSel = id === selected;
                  return (
                    <div
                      key={id}
                      draggable
                      onDragStart={(e) => e.dataTransfer.setData('text/plain', id)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const dragged = e.dataTransfer.getData('text/plain');
                        if (dragged && dragged !== id) move(dragged, c.id, id);
                      }}
                      onClick={() => selectLetter(id)}
                      title={`Line ${l.line + 1}, letter ${l.char} · ${l.def.leds.length} LEDs · chain position ${k + 1}`}
                      className={`flex cursor-grab items-center gap-0.5 rounded border px-1 py-0.5 font-mono text-xs ${isSel ? 'border-sky-400 bg-sky-900/60' : 'border-zinc-700 bg-zinc-800'}`}
                    >
                      <GripVertical size={10} className="text-zinc-500" />
                      {l.char}
                      <sub className="text-[9px] text-zinc-500">{l.def.leds.length}</sub>
                    </div>
                  );
                })}
                {c.letterIds.length === 0 && <span className="text-[11px] italic text-zinc-600">Drop letters here</span>}
              </div>
            </div>
          );
        })}
        <p className="text-[11px] text-zinc-500">
          Total {map.total} px · {(map.total * profile.ampsPerPixel).toFixed(1)} A max at 12 V. Click a letter in 3D to calibrate it.
        </p>
      </Section>
      <PushShowButton model={model} variant="wiring" />
    </div>
  );
}
