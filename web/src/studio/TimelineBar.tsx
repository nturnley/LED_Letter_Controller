import { Pause, Play, SkipBack } from 'lucide-react';
import { engine } from '../sim/engine';
import { useStudio } from '../state/store';
import { effectName } from '../sim/effects';

/** Show timeline: one block per step, width proportional to its duration. */
export function TimelineBar() {
  const choreo = useStudio((s) => s.project.choreo);
  const liveStep = useStudio((s) => s.liveStep);
  const playing = useStudio((s) => s.playing);
  const selectedStepId = useStudio((s) => s.selectedStepId);
  const set = useStudio((s) => s.set);
  const total = choreo.steps.reduce((a, s) => a + s.durationS, 0) || 1;

  const toggle = () => {
    const now = performance.now();
    if (playing && !selectedStepId) {
      engine.pause(now);
      set({ playing: false });
    } else {
      engine.play(now, selectedStepId ? Math.max(0, choreo.steps.findIndex((s) => s.id === selectedStepId)) : engine.stepIndex);
      set({ playing: true, selectedStepId: null });
    }
  };

  return (
    <div className="flex h-14 shrink-0 items-center gap-2 border-t border-zinc-800 bg-zinc-950 px-3">
      <button type="button" className="rounded p-1.5 hover:bg-zinc-800" title="Restart" onClick={() => { engine.play(performance.now(), 0); set({ playing: true, selectedStepId: null }); }}>
        <SkipBack size={16} />
      </button>
      <button type="button" className="rounded bg-sky-600 p-1.5 hover:bg-sky-500" title={playing && !selectedStepId ? 'Pause' : 'Play show'} onClick={toggle}>
        {playing && !selectedStepId ? <Pause size={16} /> : <Play size={16} />}
      </button>
      <div className="flex h-9 flex-1 gap-px overflow-hidden rounded">
        {choreo.steps.map((s, i) => {
          const active = selectedStepId ? s.id === selectedStepId : i === liveStep;
          const c = s.spatial ? s.spatial.state.col[0] : s.fallback.on ? s.fallback.col[0] : Object.values(s.letters)[0]?.col[0] ?? [60, 60, 60];
          return (
            <button
              key={s.id}
              type="button"
              title={`${s.name} · ${s.durationS}s · ${s.spatial ? 'spatial sweep' : effectName(s.fallback.fx)}`}
              onClick={() => {
                set({ selectedStepId: s.id, playing: false, panel: 'studio' });
                engine.showStep(i);
              }}
              className={`relative min-w-1 overflow-hidden text-left text-[10px] transition ${active ? 'ring-2 ring-inset ring-sky-400' : 'opacity-80 hover:opacity-100'}`}
              style={{ flexGrow: s.durationS / total, background: `linear-gradient(180deg, rgb(${c.join(',')}) 0 4px, #27272a 4px)` }}
            >
              <span className="block truncate px-1 pt-1.5 text-zinc-300">{s.name}</span>
            </button>
          );
        })}
      </div>
      <span className="w-20 text-right text-[11px] tabular-nums text-zinc-400">
        {choreo.steps.length} steps · {Math.round(total)}s
      </span>
    </div>
  );
}
