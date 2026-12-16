import { ArrowDown, ArrowUp, Copy, Eye, Plus, Trash2 } from 'lucide-react';
import { useMemo } from 'react';
import { compileShow } from '../hardware/wledCompiler';
import { useHardware } from '../hardware/useHardware';
import { engine } from '../sim/engine';
import { effectName } from '../sim/effects';
import { useStudio } from '../state/store';
import type { SignModel } from '../state/useSignModel';
import type { ChoreoStep, SegmentGrouping, SpatialAxis } from '../types';
import { PushShowButton } from './PushShowButton';
import { Button, Field, NumberInput, Section, Select, Slider, Toggle } from '../ui/controls';
import { blankStep, OFF, segState, stepId } from './macros';
import { MacroPanel } from './MacroPanel';
import { SegmentEditor } from './SegmentEditor';

export function StudioPanel({ model }: { model: SignModel }) {
  const choreo = useStudio((s) => s.project.choreo);
  const setChoreo = useStudio((s) => s.setChoreo);
  const updateStep = useStudio((s) => s.updateStep);
  const selectedStepId = useStudio((s) => s.selectedStepId);
  const selectedLetterId = useStudio((s) => s.selectedLetterId);
  const selectLetter = useStudio((s) => s.selectLetter);
  const set = useStudio((s) => s.set);
  const maxseg = useHardware((s) => s.info?.leds?.maxseg);
  const show = useMemo(() => compileShow(choreo, model.map, model.profile, maxseg), [choreo, model.map, model.profile, maxseg]);
  const step = choreo.steps.find((s) => s.id === selectedStepId);
  const stepIndex = step ? choreo.steps.indexOf(step) : -1;
  const letters = [...model.layout.letters].sort((a, b) => a.readingIndex - b.readingIndex);

  const selectStep = (s: ChoreoStep | null) => {
    set({ selectedStepId: s?.id ?? null, playing: !s });
    if (s) engine.showStep(choreo.steps.indexOf(s));
    else engine.play(performance.now(), 0);
  };

  const moveStep = (i: number, d: -1 | 1) => {
    const steps = [...choreo.steps];
    const j = i + d;
    if (j < 0 || j >= steps.length) return;
    [steps[i], steps[j]] = [steps[j]!, steps[i]!];
    setChoreo({ steps });
  };

  // In word grouping one edit covers every letter of the word.
  const editTargets = (letterId: string) => {
    if (choreo.grouping !== 'word') return [letterId];
    const w = model.layout.letters.find((l) => l.id === letterId)?.word;
    return model.layout.letters.filter((l) => l.word === w).map((l) => l.id);
  };

  return (
    <div>
      <Section title="Segments">
        <Field label="Grouping" hint="How letters become WLED segments">
          <Select<SegmentGrouping>
            width="w-44"
            value={choreo.grouping}
            onChange={(grouping) => setChoreo({ grouping })}
            options={[
              { value: 'letter', label: 'One per letter' },
              { value: 'word', label: 'One per word' },
              { value: 'merge', label: 'Merge identical neighbours' },
            ]}
          />
        </Field>
        <p className={`text-[11px] ${show.maxSegments > (maxseg ?? model.profile.maxSegments) ? 'text-amber-300' : 'text-zinc-500'}`}>
          Busiest step uses {show.maxSegments} of {maxseg ?? model.profile.maxSegments} segments{maxseg ? ' (from controller)' : ' (ESP32 default; 64 with PSRAM)'}.
        </p>
        {show.warnings.map((w) => (
          <p key={w} className="rounded bg-amber-950/60 px-2 py-1 text-[11px] text-amber-200">
            {w}
            {w.includes('allows') && (
              <Button className="ml-2" onClick={() => setChoreo({ grouping: 'merge' })}>
                Group now
              </Button>
            )}
          </p>
        ))}
      </Section>

      <Section
        title={`Steps (${choreo.steps.length}) → presets ${choreo.firstPresetId}–${choreo.firstPresetId + choreo.steps.length - 1}`}
        right={
          <Button onClick={() => setChoreo({ steps: [...choreo.steps, blankStep(`Step_${String(choreo.steps.length + 1).padStart(2, '0')}`)] })}>
            <Plus size={13} /> Step
          </Button>
        }
      >
        <div className="max-h-56 space-y-0.5 overflow-y-auto pr-1">
          {choreo.steps.map((s, i) => (
            <div
              key={s.id}
              onClick={() => selectStep(s.id === selectedStepId ? null : s)}
              className={`flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-xs ${s.id === selectedStepId ? 'bg-sky-900/70' : 'hover:bg-zinc-800'}`}
            >
              <span className="w-5 text-right text-[10px] tabular-nums text-zinc-500">{choreo.firstPresetId + i}</span>
              <span className="flex-1 truncate">{s.name}</span>
              <span className="text-[10px] tabular-nums text-zinc-400">{s.durationS}s</span>
              <Button variant="ghost" title="Move up" onClick={() => moveStep(i, -1)}>
                <ArrowUp size={11} />
              </Button>
              <Button variant="ghost" title="Move down" onClick={() => moveStep(i, 1)}>
                <ArrowDown size={11} />
              </Button>
              <Button
                variant="ghost"
                title="Duplicate"
                onClick={() => {
                  const steps = [...choreo.steps];
                  steps.splice(i + 1, 0, { ...structuredClone(s), id: stepId(), name: `${s.name}_copy` });
                  setChoreo({ steps });
                }}
              >
                <Copy size={11} />
              </Button>
              <Button
                variant="ghost"
                title="Delete"
                onClick={() => {
                  if (s.id === selectedStepId) selectStep(null);
                  setChoreo({ steps: choreo.steps.filter((x) => x.id !== s.id) });
                }}
              >
                <Trash2 size={11} />
              </Button>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
          <Field label="Playlist ID">
            <NumberInput width="w-14" value={choreo.playlistId} min={1} max={250} onChange={(v) => setChoreo({ playlistId: v })} />
          </Field>
          <Field label="First preset">
            <NumberInput width="w-14" value={choreo.firstPresetId} min={1} max={249} onChange={(v) => setChoreo({ firstPresetId: v })} />
          </Field>
          <Field label="Repeat" hint="0 = loop forever">
            <NumberInput width="w-14" value={choreo.repeat} min={0} max={127} onChange={(v) => setChoreo({ repeat: v })} />
          </Field>
          <Field label="Name">
            <input className="w-20 rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-xs" value={choreo.playlistName} onChange={(e) => setChoreo({ playlistName: e.target.value })} />
          </Field>
        </div>
        {choreo.firstPresetId + choreo.steps.length - 1 >= choreo.playlistId && choreo.firstPresetId <= choreo.playlistId && (
          <p className="text-[11px] text-rose-300">Step presets overlap the playlist ID. Move the playlist or the first preset.</p>
        )}
      </Section>

      {step && (
        <Section title={`Edit step ${stepIndex + 1}`} right={<Button variant="ghost" onClick={() => selectStep(null)}><Eye size={12} /> Play show</Button>}>
          <Field label="Name">
            <input className="w-40 rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-xs" value={step.name} onChange={(e) => updateStep(step.id, (s) => ({ ...s, name: e.target.value }))} />
          </Field>
          <Field label="Duration">
            <NumberInput value={step.durationS} step={0.1} min={0.1} max={6553} onChange={(v) => updateStep(step.id, (s) => ({ ...s, durationS: v }))} suffix="s" />
          </Field>
          <Field label="Crossfade in" hint="WLED transition (sent in 100 ms units)">
            <NumberInput value={step.transitionMs} step={100} min={0} max={65000} onChange={(v) => updateStep(step.id, (s) => ({ ...s, transitionMs: v }))} suffix="ms" />
          </Field>
          <Field label="Master brightness">
            <Slider value={step.bri} onChange={(bri) => updateStep(step.id, (s) => ({ ...s, bri }))} />
          </Field>
          <Toggle
            label="Spatial sweep (whole sign, ledmap1.json)"
            checked={!!step.spatial}
            onChange={(v) =>
              updateStep(step.id, (s) => ({ ...s, spatial: v ? { axis: 'x', reverse: false, state: segState({ fx: 3, col: [[255, 60, 20], [0, 0, 0], [0, 0, 0]] }) } : undefined }))
            }
          />
          {step.spatial ? (
            <>
              <Field label="Direction">
                <Select<SpatialAxis>
                  value={step.spatial.axis}
                  onChange={(axis) => updateStep(step.id, (s) => ({ ...s, spatial: { ...s.spatial!, axis } }))}
                  options={[{ value: 'x', label: 'Left → right' }, { value: 'y', label: 'Bottom → top' }, { value: 'radial', label: 'Centre outward' }, { value: 'diag', label: 'Diagonal (slanted bars)' }]}
                />
              </Field>
              <Toggle label="Reverse" checked={step.spatial.reverse} onChange={(reverse) => updateStep(step.id, (s) => ({ ...s, spatial: { ...s.spatial!, reverse } }))} />
              <SegmentEditor state={step.spatial.state} onChange={(state) => updateStep(step.id, (s) => ({ ...s, spatial: { ...s.spatial!, state } }))} />
            </>
          ) : (
            <>
              <div className="text-[11px] text-zinc-400">Letters (click to edit; dim = uses "all letters" default)</div>
              <div className="flex flex-wrap gap-1">
                {letters.map((l) => {
                  const st = step.letters[l.id];
                  const eff = st ?? step.fallback;
                  return (
                    <button
                      key={l.id}
                      type="button"
                      onClick={() => selectLetter(l.id === selectedLetterId ? null : l.id)}
                      title={`${l.char}: ${eff.on ? effectName(eff.fx) : 'off'}`}
                      className={`h-6 w-6 rounded border font-mono text-xs ${l.id === selectedLetterId ? 'border-sky-400' : 'border-zinc-700'} ${st ? '' : 'opacity-50'}`}
                      style={{ background: eff.on ? `rgb(${eff.col[0].join(',')})` : '#18181b', color: eff.on ? '#000' : '#71717a' }}
                    >
                      {l.char}
                    </button>
                  );
                })}
              </div>
              {selectedLetterId && model.layout.letters.some((l) => l.id === selectedLetterId) ? (
                <>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-zinc-300">
                      {choreo.grouping === 'word' ? 'Word containing' : 'Letter'} {model.layout.letters.find((l) => l.id === selectedLetterId)?.char}
                    </span>
                    <span className="flex gap-1">
                      <Button
                        variant="ghost"
                        onClick={() =>
                          updateStep(step.id, (s) => {
                            const lettersMap = { ...s.letters };
                            for (const id of editTargets(selectedLetterId)) delete lettersMap[id];
                            return { ...s, letters: lettersMap };
                          })
                        }
                      >
                        Use default
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={() =>
                          updateStep(step.id, (s) => ({ ...s, letters: { ...s.letters, ...Object.fromEntries(editTargets(selectedLetterId).map((id) => [id, OFF])) } }))
                        }
                      >
                        Off
                      </Button>
                    </span>
                  </div>
                  <SegmentEditor
                    state={step.letters[selectedLetterId] ?? step.fallback}
                    onChange={(state) =>
                      updateStep(step.id, (s) => ({ ...s, letters: { ...s.letters, ...Object.fromEntries(editTargets(selectedLetterId).map((id) => [id, state])) } }))
                    }
                  />
                </>
              ) : (
                <>
                  <div className="text-[11px] text-zinc-300">All letters (default)</div>
                  <SegmentEditor state={step.fallback} onChange={(fallback) => updateStep(step.id, (s) => ({ ...s, fallback }))} />
                </>
              )}
            </>
          )}
        </Section>
      )}

      <MacroPanel model={model} />
      <PushShowButton model={model} />
    </div>
  );
}
