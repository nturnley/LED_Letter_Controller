import { Clipboard, Download, Radio, SkipBack, SkipForward, Square, Check, CircleSlash, Palette } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { linkBytesPerSec, serial, useHardware } from '../hardware/useHardware';
import { streamBudget } from '../hardware/tpm2';
import { engine } from '../sim/engine';
import { renderSegment } from '../sim/effects';
import {
  buildReport,
  deduceColorOrder,
  estimateAmps,
  PATTERNS,
  rampLevel,
  renderPattern,
  type PatternId,
  type PatternParams,
  type Verdict,
} from '../sim/letterTest';
import { useStudio } from '../state/store';
import { testActions, useTestField, useTestStore } from '../remote/testStore';
import { CUSTOM_PREFIX, findSpec, renderCustom, useCustomPatterns } from '../sim/customPatterns';
import { RemapPanel } from './RemapPanel';
import type { ChoreoStep } from '../types';
import type { SignModel } from '../state/useSignModel';
import type { PlacedLetter } from '../sign/layout';
import { HealthBadge } from './HealthBadge';
import { Button, ColorInput, downloadBlob, Field, NumberInput, Section, Select, Slider, Toggle } from './controls';

const MM_PER_IN = 25.4;
const ALL_STEPS = '__all';

/** The show step's state for one letter, exactly as the engine and the compiler pick it. */
function stepStateFor(step: ChoreoStep, letterId: string) {
  return step.spatial?.state ?? step.letters[letterId] ?? step.fallback;
}

function Row({ k, v, warn }: { k: string; v: string | number | undefined; warn?: boolean }) {
  return (
    <div className="flex justify-between gap-2">
      <span className="text-zinc-500">{k}</span>
      <span className={`tabular-nums ${warn ? 'text-amber-300' : 'text-zinc-200'}`}>{v ?? '—'}</span>
    </div>
  );
}

const fmtUptime = (s?: number) => (s === undefined ? undefined : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ${s % 60}s`);

/** Bench test: drive one letter, or several chained letters, with diagnostic patterns and collect data. */
export function TestPanel({ model }: { model: SignModel }) {
  const hw = useHardware();
  const overrides = useStudio((s) => s.project.overrides);
  const steps = useStudio((s) => s.project.choreo.steps);
  const letters = model.layout.letters;
  const [picked, setPicked] = useTestField('picked');
  const customSpecs = useCustomPatterns((s) => s.specs);
  // The picked letters as one string, in the order they are wired (global pixel order).
  const segs = useMemo(() => {
    const list = picked
      .map((id) => letters.find((l) => l.id === id))
      .filter((l): l is PlacedLetter => !!l && !!model.map.letterRanges[l.id])
      .map((l) => ({ letter: l, range: model.map.letterRanges[l.id]!, ov: overrides[l.id] }))
      .sort((a, b) => a.range.start - b.range.start);
    let offset = 0;
    return list.map((s) => {
      const out = { ...s, count: s.range.stop - s.range.start, offset };
      offset += out.count;
      return out;
    });
  }, [picked, letters, model.map.letterRanges, overrides]);
  const n = segs.reduce((a, s) => a + s.count, 0);
  const letter = segs[0]?.letter;
  const letterId = segs.map((s) => s.letter.id).join(',');
  const label = segs.map((s) => s.letter.char).join('');
  const channel = letter ? model.map.channels.find((c) => c.letterIds.includes(letter.id)) : undefined;
  const chained = segs.every((s, i) => i === 0 || s.range.start === segs[i - 1]!.range.stop);
  const locate = (k: number) => {
    const seg = segs.find((s) => k >= s.offset && k < s.offset + s.count) ?? segs[0]!;
    return { seg, within: k - seg.offset };
  };

  const [pattern, setPattern] = useTestField('pattern');
  const [stepSel, setStepSel] = useTestField('stepSel');
  const [params, setParams] = useTestField('params');
  const [fps, setFps] = useTestField('fps');
  const [blankRest, setBlankRest] = useTestField('blankRest');
  const [verdicts, setVerdicts] = useTestField('verdicts');
  const [probeSeen, setProbeSeen] = useState<[string, string, string]>(['', '', '']);
  const [autoRead, setAutoRead] = useState(false);
  const [amps, setAmps] = useState({ now: 0, peak: 0 });
  const [rampStep, setRampStep] = useState(1);
  const [raw, setRaw] = useState('{"on":true,"bri":60,"seg":[{"id":0,"col":[[255,0,0]],"fx":0}]}');
  const [rawReply, setRawReply] = useState('');
  const [note, setNote] = useState<string | null>(null);

  const p = (patch: Partial<PatternParams>) => setParams((cur: PatternParams) => ({ ...cur, ...patch }));

  // Hole positions in chain order (letter-local millimetres).
  const ctx = useMemo(() => {
    const xs = new Float32Array(n);
    const ys = new Float32Array(n);
    const local = new Int32Array(n);
    const owner = new Int32Array(n);
    const outer = new Uint8Array(n);
    for (const [si, sg] of segs.entries()) {
      for (let j = 0; j < sg.count; j++) {
        const li = model.map.localOf[sg.range.start + j]!;
        const led = sg.letter.def.leds[li]!;
        const pos = sg.ov?.ledPositions[li] ?? led.position;
        xs[sg.offset + j] = pos[0];
        ys[sg.offset + j] = pos[1];
        local[sg.offset + j] = li;
        owner[sg.offset + j] = si;
        outer[sg.offset + j] = led.contourGroup === 'outer' ? 1 : 0;
      }
    }
    return { n, xs, ys, local, owner, outer };
  }, [n, segs, model.map.localOf]);
  // Hop lengths within each letter; NaN where the string crosses from one letter to the next.
  const hop = useMemo(() => {
    const hops: number[] = [];
    for (let k = 1; k < n; k++) {
      const first = segs.some((sg) => sg.offset === k);
      hops.push(first ? NaN : Math.hypot(ctx.xs[k]! - ctx.xs[k - 1]!, ctx.ys[k]! - ctx.ys[k - 1]!));
    }
    const real = hops.filter((h) => !Number.isNaN(h));
    return {
      hops,
      max: real.length ? Math.max(...real) : 0,
      min: real.length ? Math.min(...real) : 0,
      mean: real.length ? real.reduce((x, y) => x + y, 0) / real.length : 0,
    };
  }, [ctx, n, segs]);

  // The engine and streamer read the latest settings through a ref so they never re-subscribe.
  const chosenStep = stepSel || steps.find((x) => /candy/i.test(x.name))?.id || steps[0]?.id || '';
  const live = useRef({ pattern, params, ctx, segs, t0: performance.now(), steps, chosenStep });
  live.current = { ...live.current, pattern, params, ctx, segs, steps, chosenStep };
  const indices = useMemo(() => Int32Array.from({ length: n }, (_, i) => i), [n]);
  const scratch = useRef(new Uint8Array(0));
  const indicesRef = useRef(new Int32Array(0));
  indicesRef.current = indices;
  const concat = useRef(new Uint8Array(0));
  const wire = useRef(new Uint8Array(0));
  /** The picked letters' pixels from the shared frame, joined into one string in wiring order (used for the current estimate). */
  const sliceFrame = () => {
    const L = live.current;
    if (concat.current.length !== L.ctx.n * 3) concat.current = new Uint8Array(L.ctx.n * 3);
    for (const sg of L.segs) concat.current.set(engine.frame.subarray(sg.range.start * 3, sg.range.stop * 3), sg.offset * 3);
    return concat.current;
  };
  /** How many pixels a streamed frame must span: a tpm2 frame always starts at pixel 0, so it runs up to the last picked pixel. */
  const spanOf = () => Math.max(0, ...live.current.segs.map((sg) => sg.range.stop));
  /** The frame as the controller needs it: every picked letter at its real pixel position, everything else black. */
  const wireFrame = () => {
    const L = live.current;
    const span = spanOf();
    if (wire.current.length !== span * 3) wire.current = new Uint8Array(span * 3);
    else wire.current.fill(0);
    for (const sg of L.segs) wire.current.set(engine.frame.subarray(sg.range.start * 3, sg.range.stop * 3), sg.range.start * 3);
    return wire.current;
  };

  useEffect(() => {
    live.current.t0 = performance.now();
  }, [pattern, letterId]);
  useEffect(() => {
    setVerdicts({});
    setParams((cur) => ({ ...cur, index: 0 }));
  }, [letterId]);

  useEffect(() => {
    engine.mode = 'test';
    engine.testFill = (frame, now) => {
      const L = live.current;
      if (!L.segs.length || L.ctx.n === 0) return;
      if (scratch.current.length < L.ctx.n * 3) scratch.current = new Uint8Array(L.ctx.n * 3);
      if (L.pattern === 'step') {
        const ms = now - L.t0;
        let step = L.steps.find((x) => x.id === L.chosenStep);
        if (L.chosenStep === ALL_STEPS && L.steps.length) {
          const total = L.steps.reduce((a, x) => a + Math.max(100, x.durationS * 1000), 0);
          let at = ms % total;
          step = L.steps.find((x) => (at -= Math.max(100, x.durationS * 1000)) < 0) ?? L.steps[0];
        }
        scratch.current.fill(0, 0, L.ctx.n * 3);
        if (step) {
          for (const sg of L.segs) renderSegment(scratch.current, indicesRef.current.subarray(sg.offset, sg.offset + sg.count), stepStateFor(step, sg.letter.id), now, step.bri);
          for (let i = 0; i < L.ctx.n * 3; i++) scratch.current[i] = Math.round(scratch.current[i]! * L.params.master);
        }
      } else if (L.pattern.startsWith(CUSTOM_PREFIX)) {
        renderCustom(scratch.current, L.ctx, L.pattern, L.params, (now - L.t0) / 1000);
      } else renderPattern(scratch.current, L.ctx, L.pattern as PatternId, L.params, (now - L.t0) / 1000);
      for (const sg of L.segs) frame.set(scratch.current.subarray(sg.offset * 3, (sg.offset + sg.count) * 3), sg.range.start * 3);
    };
    const meter = setInterval(() => {
      const L = live.current;
      const a = estimateAmps(sliceFrame(), L.ctx.n);
      setAmps((cur) => ({ now: a, peak: Math.max(cur.peak, a) }));
      const snap = useTestStore.getState().snapshot;
      useTestStore.setState({ snapshot: { ...snap, n: L.ctx.n, label: L.segs.map((x) => x.letter.char).join(''), ampsNow: a, ampsPeak: Math.max(snap.ampsPeak, a), mounted: true } });
      setRampStep(rampLevel((performance.now() - L.t0) / 1000));
    }, 400);
    return () => {
      clearInterval(meter);
      testActions.current = null;
      useTestStore.setState((st) => ({ snapshot: { ...st.snapshot, mounted: false } }));
      engine.testFill = null;
      if (useHardware.getState().streaming) void useHardware.getState().stopStream();
      engine.play(performance.now(), 0);
    };
  }, []);

  useEffect(() => {
    if (!autoRead || !hw.connected) return;
    const id = setInterval(() => void useHardware.getState().readback(), 3000);
    return () => clearInterval(id);
  }, [autoRead, hw.connected]);

  const deviceCount = hw.info?.leds?.count;
  const span = Math.max(n, spanOf());
  const bytesPerSec = linkBytesPerSec();
  const budget = streamBudget(span, fps, bytesPerSec * 10);
  const frameBytes = span * 3 + 5;
  const maxFps = bytesPerSec / Math.max(frameBytes, 1);
  const st = hw.streamStats;

  const startSend = async () => {
    setNote(null);
    if (blankRest && deviceCount && deviceCount > n) {
      try {
        await hw.sendFrame(new Uint8Array(deviceCount * 3));
      } catch (e) {
        setNote(`Could not blank the strip: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    // Stay at the current baud: reopening the port to change it resets many ESP32 boards.
    const usable = Math.max(1, Math.floor(maxFps * 0.9));
    if (fps > usable) {
      setFps(usable);
      setNote(`${fps} fps does not fit through the link with ${span} pixels, so the rate was lowered to ${usable} fps.`);
    }
    await hw.startStream(span, Math.min(fps, usable), wireFrame, { escalate: false });
  };

  testActions.current = { start: () => startSend(), stop: () => hw.stopStream(), wled: (k) => wledSide(k) };

  const wledSide = async (kind: 'white' | 'rainbow' | 'off') => {
    setNote(null);
    if (hw.streaming) await hw.stopStream();
    const segs = live.current.segs.map((sg, i) => ({ id: i, start: sg.range.start, stop: sg.range.stop, col: [[255, 255, 255]], fx: kind === 'rainbow' ? 9 : 0, sx: 128 }));
    const body = kind === 'off' ? { on: false, v: true } : { on: true, bri: 128, lor: 0, seg: segs, v: true };
    try {
      await hw.request(JSON.stringify(body));
      setNote(
        kind === 'off'
          ? 'Sent “off” through WLED itself.'
          : `Asked WLED itself (no USB streaming) to show ${kind === 'white' ? 'solid white' : 'the Rainbow effect'} on the picked letters. If this works but streaming does not, the problem is the serial link, not the strip.`,
      );
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    }
  };

  const sendRaw = async () => {
    setRawReply('…');
    try {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      obj.v = true;
      const reply = await hw.request(JSON.stringify(obj));
      setRawReply(JSON.stringify(reply.state ?? reply, null, 1).slice(0, 1200));
    } catch (e) {
      setRawReply(e instanceof Error ? e.message : String(e));
    }
  };

  const k = Math.min(Math.max(params.index, 0), Math.max(n - 1, 0));
  const mark = (v: Verdict) => {
    setVerdicts((cur) => ({ ...cur, [k]: v }));
    p({ index: Math.min(k + 1, n - 1) });
  };
  const counts = Object.values(verdicts).reduce(
    (a, v) => ({ ...a, [v]: a[v] + 1 }),
    { ok: 0, dark: 0, wrong: 0 } as Record<Verdict, number>,
  );
  const problems = Object.entries(verdicts)
    .filter(([, v]) => v !== 'ok')
    .map(([i, v]) => [Number(i), v] as const)
    .sort((a, b) => a[0] - b[0]);
  const detected = probeSeen.every(Boolean) ? deduceColorOrder(...probeSeen) : null;

  const report = () =>
    buildReport({
      letter: label || '?',
      count: n,
      channel: channel?.id ?? null,
      gpio: channel?.gpio ?? null,
      entryIndex: segs[0]?.ov?.entryIndex ?? 0,
      reversed: segs[0]?.ov?.reversed ?? false,
      labelOf: (i) => { const { seg, within } = locate(i); return `${seg.letter.char} hole #${ctx.local[i]} (${within + 1} of ${seg.count})`; },
      colorOrder: detected,
      verdicts,
      localIndexOf: (i) => ctx.local[i] ?? i,
      positionOf: (i) => [ctx.xs[i] ?? 0, ctx.ys[i] ?? 0],
      hop,
      device: {
        firmware: hw.info?.ver ? `WLED ${hw.info.ver}` : undefined,
        name: hw.info?.name,
        'LEDs configured': deviceCount,
        'WLED fps': hw.info?.leds?.fps,
        'WLED power estimate mA': hw.info?.leds?.pwr,
        'free heap': hw.info?.freeheap,
        uptime: fmtUptime(hw.info?.uptime),
        'wifi signal %': hw.info?.wifi?.signal,
        ip: hw.info?.ip,
      },
      stream: {
        baud: hw.mode === 'net' ? 0 : serial.baud,
        'target fps': fps,
        'actual fps': st.fps ? st.fps.toFixed(1) : undefined,
        'frames sent': st.sent,
        'frames dropped': st.dropped,
        'avg write ms': st.avgMs ? st.avgMs.toFixed(1) : undefined,
        'max write ms': st.maxMs ? st.maxMs.toFixed(1) : undefined,
        'peak est. current A': amps.peak.toFixed(2),
      },
      when: new Date().toLocaleString(),
    });

  if (!letters.length) return <p className="p-3 text-xs text-zinc-500">Load the sign first (Sign tab).</p>;

  const stepObj = steps.find((x) => x.id === chosenStep);
  const stepState = stepObj && letter ? stepStateFor(stepObj, letter.id) : undefined;
  const info =
    pattern === 'step'
      ? {
          id: 'step' as const,
          label: 'Show step',
          expect:
            chosenStep === ALL_STEPS
              ? 'Plays every step of your show in order on the picked letter(s), using each step’s own duration. The same effect engine as the 3D preview, streamed to the real LEDs.'
              : `Runs “${stepObj?.name ?? '?'}” on the picked letter(s) only, exactly as the preview shows it${stepState ? ` (WLED effect ${stepState.fx}, speed ${stepState.sx}, intensity ${stepState.ix})` : ''}. Each letter runs its own copy of the effect along its wire order.`,
        }
      : pattern.startsWith(CUSTOM_PREFIX)
        ? { id: pattern, label: findSpec(pattern)?.label ?? pattern, expect: findSpec(pattern)?.expect ?? (findSpec(pattern) ? 'A pattern you defined.' : 'This custom pattern no longer exists. Pick another.') }
        : PATTERNS.find((x) => x.id === pattern) ?? PATTERNS[0]!;
  const focus = pattern === 'inspect' ? k : pattern === 'firstN' ? Math.min(Math.max(params.count, 1), n) - 1 : null;
  const sending = hw.streaming;

  return (
    <div>
      <Section title="Letters under test">
        <div className="flex flex-wrap gap-1">
          {letters.map((l) => {
            const on = picked.includes(l.id);
            return (
              <button
                key={l.id}
                type="button"
                title={`Line ${l.line + 1} · ${l.def.leds.length} LEDs`}
                onClick={() => setPicked((cur) => (on ? cur.filter((x) => x !== l.id) : [...cur, l.id]))}
                className={`rounded border px-1.5 py-0.5 font-mono text-xs ${on ? 'border-sky-400 bg-sky-900/60 text-white' : 'border-zinc-700 bg-zinc-800 text-zinc-300'}`}
              >
                {l.char}
                <sub className="text-[9px] text-zinc-500">{l.def.leds.length}</sub>
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-1">
          {model.map.channels
            .filter((c) => c.letterIds.length)
            .map((c) => (
              <Button key={c.id} title={`Pick every letter wired to output ${c.id}`} onClick={() => setPicked(c.letterIds)}>
                All of CH{c.id}
              </Button>
            ))}
          <Button onClick={() => setPicked([])}>Clear</Button>
        </div>
        <div className="space-y-0.5 rounded bg-zinc-900 p-2 text-[11px]">
          <Row k="Picked" v={label || 'none'} />
          <Row k="LEDs in this string" v={n} />
          <Row k="Chain" v={channel ? `CH${channel.id} · GPIO ${channel.gpio}` : '—'} />
          {segs.length === 1 && <Row k="Entry hole / direction" v={`${segs[0]!.ov?.entryIndex ?? 0} · ${segs[0]!.ov?.reversed ? 'reversed' : 'normal'}`} />}
          <Row k="Hole spacing along wire" v={`${hop.min.toFixed(0)}–${hop.max.toFixed(0)} mm (avg ${hop.mean.toFixed(0)})`} warn={hop.max > 4 * MM_PER_IN} />
        </div>
        {hop.max > 4 * MM_PER_IN && (
          <p className="text-[11px] text-amber-300">The longest hop is {hop.max.toFixed(0)} mm, more than 4 in (101.6 mm). A string with 4 in between pixels cannot reach.</p>
        )}
        {!chained && segs.length > 1 && (
          <p className="text-[11px] text-amber-300">These letters are not next to each other in the chain, so the test treats them as one string in this order. Wire them that way, or pick letters that are neighbours.</p>
        )}
        <p className="text-[11px] text-zinc-500">
          Plug the first letter into the first output and chain the rest after it in the order shown. The test sends the string to the controller as pixels 0–{Math.max(n - 1, 0)}, whatever its place in the sign.
        </p>
      </Section>

      <Section title="Send to controller">
        <div className="flex flex-wrap gap-1">
          {!sending ? (
            <Button variant="primary" disabled={!hw.connected || hw.busy || n === 0} onClick={() => void startSend()}>
              <Radio size={13} /> Start streaming
            </Button>
          ) : (
            <Button variant="danger" disabled={hw.busy} onClick={() => void hw.stopStream()}>
              <Square size={13} /> Stop
            </Button>
          )}
          <Button
            disabled={!hw.connected || hw.busy}
            title="Stops streaming and turns the strip off through WLED"
            onClick={() => void wledSide('off')}
          >
            All off
          </Button>
        </div>
        <HealthBadge compact />
        {!hw.connected && <p className="text-[11px] text-zinc-500">Connect to the controller (Hardware tab, Wi-Fi) to drive the real letters. The 3D preview works without it.</p>}
        <Field label="Frame rate">
          <NumberInput value={fps} min={5} max={60} onChange={setFps} suffix="fps" />
        </Field>
        <Toggle label="Black out the rest of the strip first" checked={blankRest} onChange={setBlankRest} />
        <Field label="Brightness" hint="Scales every pattern except the power ramp">
          <Slider value={Math.round(params.master * 100)} min={1} max={100} onChange={(v) => p({ master: v / 100 })} />
        </Field>
        {!budget.ok && <p className="text-[11px] text-amber-300">This rate needs more than the link can carry; frames will drop.</p>}
        {note && <p className="rounded bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300">{note}</p>}
        {hw.error && <p className="rounded bg-rose-950/70 px-2 py-1 text-[11px] text-rose-200">{hw.error}</p>}
      </Section>

      {segs.length === 1 && (
        <Section title="Re-map this letter's wiring">
          <RemapPanel letter={segs[0]!.letter} override={segs[0]!.ov} />
        </Section>
      )}

      <Section title="Pattern">
        <div className="grid grid-cols-2 gap-1">
          {PATTERNS.map((x) => (
            <Button key={x.id} variant={pattern === x.id ? 'primary' : 'default'} onClick={() => setPattern(x.id)}>
              {x.label}
            </Button>
          ))}
        </div>
        {customSpecs.length > 0 && (
          <div className="grid grid-cols-2 gap-1" data-testid="custom-patterns">
            {customSpecs.map((x) => (
              <Button key={x.id} variant={pattern === CUSTOM_PREFIX + x.id ? 'primary' : 'default'} onClick={() => setPattern((CUSTOM_PREFIX + x.id) as never)}>
                {x.label}
              </Button>
            ))}
          </div>
        )}
        <Button variant={pattern === 'step' ? 'primary' : 'default'} onClick={() => setPattern('step')} disabled={!steps.length}>
          Show step (from the Studio)
        </Button>
        {pattern === 'step' && (
          <Field label="Step">
            <Select
              width="w-44"
              value={chosenStep}
              onChange={(v) => {
                setStepSel(v);
                live.current.t0 = performance.now();
              }}
              options={[...steps.map((x) => ({ value: x.id, label: `${x.name} (${x.durationS}s)` })), { value: ALL_STEPS, label: 'All steps in order' }]}
            />
          </Field>
        )}
        <p className="rounded bg-zinc-900 p-2 text-[11px] leading-snug text-zinc-300">
          <b>What you should see:</b> {info.expect}
        </p>

        {['solid', 'walk', 'firstN', 'sweep'].includes(pattern) && (
          <Field label="Colour">
            <ColorInput value={params.color} onChange={(color) => p({ color })} />
          </Field>
        )}
        {(['walk', 'rainbow', 'sweep', 'fade', 'swap', 'celebrate'].includes(pattern) || pattern.startsWith(CUSTOM_PREFIX)) && (
          <Field label="Speed">
            <Slider value={params.speed} min={1} max={60} onChange={(speed) => p({ speed })} />
          </Field>
        )}
        {pattern === 'walk' && (
          <Field label="Tail length">
            <NumberInput value={params.trail} min={0} max={20} onChange={(trail) => p({ trail })} />
          </Field>
        )}
        {pattern === 'sweep' && (
          <Field label="Direction">
            <Select width="w-28" value={params.axis} onChange={(axis) => p({ axis })} options={[{ value: 'x', label: 'Left → right' }, { value: 'y', label: 'Bottom → top' }]} />
          </Field>
        )}
        {pattern === 'firstN' && (
          <Field label="Light the first">
            <Slider value={Math.min(params.count, n)} min={0} max={Math.max(n, 1)} onChange={(count) => p({ count })} />
          </Field>
        )}
        {(pattern === 'markers' || pattern === 'checker') && (
          <Field label={pattern === 'markers' ? 'Mark every' : 'Block size'}>
            <NumberInput value={params.every} min={1} max={Math.max(n, 1)} onChange={(every) => p({ every })} />
          </Field>
        )}
        {pattern === 'probe' && (
          <div className="flex gap-1">
            {(['Red', 'Green', 'Blue', 'White'] as const).map((name, i) => (
              <Button key={name} variant={params.probe === i ? 'primary' : 'default'} onClick={() => p({ probe: i as 0 | 1 | 2 | 3 })}>
                {name}
              </Button>
            ))}
          </div>
        )}
        {pattern === 'ramp' && (
          <p className="text-[11px] text-amber-200">
            Now at {rampStep * 10}% white on all {n} LEDs, ignoring the brightness slider. Watch the far end for dimming or a tint.
          </p>
        )}

        {pattern === 'inspect' && (
          <div className="space-y-1 rounded border border-zinc-800 p-1.5">
            <div className="flex items-center gap-1">
              <Button disabled={k <= 0} onClick={() => p({ index: k - 1 })}>
                <SkipBack size={12} />
              </Button>
              <NumberInput value={k} min={0} max={Math.max(n - 1, 0)} onChange={(index) => p({ index })} />
              <span className="text-[11px] text-zinc-500">of {n - 1}</span>
              <Button disabled={k >= n - 1} onClick={() => p({ index: k + 1 })}>
                <SkipForward size={12} />
              </Button>
              <span className="ml-auto text-[11px]">
                {verdicts[k] ? (verdicts[k] === 'ok' ? <span className="text-emerald-300">checked OK</span> : <span className="text-rose-300">{verdicts[k] === 'dark' ? 'marked dark' : 'wrong colour'}</span>) : <span className="text-zinc-500">unchecked</span>}
              </span>
            </div>
            <div className="flex gap-1">
              <Button variant="primary" onClick={() => mark('ok')}>
                <Check size={12} /> OK, next
              </Button>
              <Button variant="danger" onClick={() => mark('dark')}>
                <CircleSlash size={12} /> Dark
              </Button>
              <Button variant="danger" onClick={() => mark('wrong')}>
                <Palette size={12} /> Wrong colour
              </Button>
            </div>
            <Toggle label="Show previous (red) and next (blue) LEDs dimly" checked={params.neighbors} onChange={(neighbors) => p({ neighbors })} />
          </div>
        )}
      </Section>

      {focus !== null && n > 0 && (
        <Section title={`LED ${focus} details`}>
          <div className="space-y-0.5 rounded bg-zinc-900 p-2 text-[11px]">
            <Row k="Letter" v={`${locate(focus).seg.letter.char} · LED ${locate(focus).within + 1} of ${locate(focus).seg.count}`} />
            <Row k="Position on the whole string" v={`${focus + 1} of ${n}`} />
            <Row k="Hole number in the model" v={`#${ctx.local[focus]}`} />
            <Row k="Position in letter" v={`x ${ctx.xs[focus]!.toFixed(1)} · y ${ctx.ys[focus]!.toFixed(1)} mm`} />
            <Row k="Wire hop from previous LED" v={focus === 0 ? 'start of strand' : Number.isNaN(hop.hops[focus - 1]!) ? 'first LED of this letter (between letters)' : `${hop.hops[focus - 1]!.toFixed(1)} mm`} warn={focus > 0 && hop.hops[focus - 1]! > 4 * MM_PER_IN} />
            <Row k="Global pixel in the full sign" v={locate(focus).seg.range.start + locate(focus).within} />
          </div>
        </Section>
      )}

      <Section title="Live data">
        <div className="space-y-0.5 rounded bg-zinc-900 p-2 text-[11px]">
          <Row k="Estimated current (picked letters)" v={`${amps.now.toFixed(2)} A · ${(amps.now * 12).toFixed(1)} W at 12 V`} />
          <Row k="Peak this session" v={`${amps.peak.toFixed(2)} A`} />
          <Row k="Frame size" v={`${frameBytes} bytes`} />
          <Row k="Link" v={hw.mode === 'net' ? `Wi-Fi · up to ${Math.min(maxFps, 60).toFixed(0)} fps` : `${serial.baud} baud · max ${maxFps.toFixed(0)} fps`} />
          <Row k="Streaming" v={sending ? 'yes' : 'no'} />
          <Row k="Actual rate" v={sending ? `${st.fps.toFixed(1)} fps (target ${fps})` : undefined} warn={sending && st.fps < fps * 0.8} />
          <Row k="Frames sent / dropped" v={`${st.sent} / ${st.dropped}`} warn={st.dropped > 0} />
          <Row k="Data sent" v={`${(st.bytes / 1000).toFixed(1)} kB`} />
          <Row k="Write time avg / max" v={st.sent ? `${st.avgMs.toFixed(1)} / ${st.maxMs.toFixed(1)} ms` : undefined} warn={st.avgMs > 1000 / fps} />
        </div>
      </Section>

      <Section
        title="What the controller reports"
        right={
          <Button disabled={!hw.connected || hw.busy} onClick={() => void hw.readback()}>
            Read now
          </Button>
        }
      >
        <Toggle label="Read every 3 s" checked={autoRead} onChange={setAutoRead} />
        <div className="space-y-0.5 rounded bg-zinc-900 p-2 text-[11px]">
          <Row k="Firmware" v={hw.info?.ver ? `WLED ${hw.info.ver} (${hw.info.arch ?? '?'})` : undefined} />
          <Row k="LEDs configured" v={deviceCount} warn={deviceCount !== undefined && deviceCount < n} />
          <Row k="WLED frame rate" v={hw.info?.leds?.fps} />
          <Row k="WLED current estimate" v={hw.info?.leds?.pwr !== undefined ? `${hw.info.leds.pwr} mA${hw.info.leds.maxpwr ? ` of ${hw.info.leds.maxpwr} limit` : ''}` : undefined} />
          <Row k="Realtime (tpm2) active" v={hw.info?.live === undefined ? undefined : hw.info.live ? `yes${hw.info.lm ? ` · ${hw.info.lm}` : ''}` : 'no'} />
          <Row k="Free memory" v={hw.info?.freeheap !== undefined ? `${(hw.info.freeheap / 1000).toFixed(0)} kB` : undefined} />
          <Row k="Uptime" v={fmtUptime(hw.info?.uptime)} warn={hw.info?.uptime !== undefined && hw.info.uptime < 30} />
          <Row k="Wi-Fi" v={hw.info?.ip && hw.info.ip !== '0.0.0.0' ? `${hw.info.ip} · ${hw.info.wifi?.signal ?? '?'}%` : 'not connected'} />
        </div>
        {hw.info?.uptime !== undefined && hw.info.uptime < 30 && <p className="text-[11px] text-amber-300">Uptime under 30 s: the controller just restarted. If that happens while testing, suspect power.</p>}
        {hw.readbacks.length > 1 && (
          <p className="text-[11px] text-zinc-500">
            {hw.readbacks.length} readings. Free memory range:{' '}
            {(Math.min(...hw.readbacks.map((r) => r.info?.freeheap ?? Infinity)) / 1000).toFixed(0)}–
            {(Math.max(...hw.readbacks.map((r) => r.info?.freeheap ?? 0)) / 1000).toFixed(0)} kB (a steady fall means a leak).
          </p>
        )}
        <div className="flex flex-wrap gap-1">
          <Button disabled={!hw.connected || hw.busy} onClick={() => void wledSide('white')} title="WLED draws it; no streaming involved">
            Solid white via WLED
          </Button>
          <Button disabled={!hw.connected || hw.busy} onClick={() => void wledSide('rainbow')}>
            Rainbow via WLED
          </Button>
        </div>
        <p className="text-[11px] text-zinc-500">These use WLED’s own effects instead of USB streaming, to tell a strip problem from a serial-link problem.</p>
      </Section>

      <Section title="Colour order check">
        <p className="text-[11px] text-zinc-500">Show Red, Green and Blue with the Colour probe pattern above, then say what colour you actually saw each time.</p>
        {(['Red', 'Green', 'Blue'] as const).map((name, i) => (
          <Field key={name} label={`Sent ${name}, saw`}>
            <Select
              width="w-24"
              value={probeSeen[i]!}
              onChange={(v) => setProbeSeen((cur) => cur.map((c, j) => (j === i ? v : c)) as [string, string, string])}
              options={[{ value: '', label: '—' }, { value: 'R', label: 'Red' }, { value: 'G', label: 'Green' }, { value: 'B', label: 'Blue' }]}
            />
          </Field>
        ))}
        {probeSeen.every(Boolean) &&
          (detected === 'RGB' ? (
            <p className="text-[11px] text-emerald-300">Colours are correct: red shows red, green shows green, blue shows blue.</p>
          ) : detected ? (
            <p className="text-[11px] text-amber-300">
              Colours are swapped ({detected}). In WLED’s LED Preferences, change Color Order for these LEDs until red shows red. If it is currently RGB, set it to <b>{detected}</b>.
            </p>
          ) : (
            <p className="text-[11px] text-rose-300">That is not a swap of red, green and blue, so a channel may be dead or two LEDs disagree. Try the Step through pattern.</p>
          ))}
      </Section>

      <Section title="Results">
        <div className="text-[11px] text-zinc-300">
          Checked {Object.keys(verdicts).length} of {n}: <span className="text-emerald-300">{counts.ok} ok</span> ·{' '}
          <span className="text-rose-300">{counts.dark} dark</span> · <span className="text-rose-300">{counts.wrong} wrong colour</span>
        </div>
        {problems.length > 0 && (
          <ul className="max-h-28 overflow-y-auto rounded bg-zinc-900 p-1.5 font-mono text-[10px] text-zinc-300">
            {problems.map(([i, v]) => (
              <li key={i}>
                LED {i} (hole #{ctx.local[i]}, x {ctx.xs[i]!.toFixed(0)} y {ctx.ys[i]!.toFixed(0)}): {v === 'dark' ? 'dark' : 'wrong colour'}
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-1">
          <Button onClick={() => void navigator.clipboard.writeText(report())}>
            <Clipboard size={12} /> Copy report
          </Button>
          <Button onClick={() => downloadBlob(new Blob([report()], { type: 'text/plain' }), `letter-${label}-test.txt`)}>
            <Download size={12} /> Download
          </Button>
          <Button onClick={() => setVerdicts({})}>Clear</Button>
        </div>
      </Section>

      <Section title="Raw WLED command">
        <textarea
          className="h-16 w-full rounded border border-zinc-700 bg-zinc-900 p-1.5 font-mono text-[10px] text-zinc-100"
          value={raw}
          spellCheck={false}
          onChange={(e) => setRaw(e.target.value)}
        />
        <Button disabled={!hw.connected || hw.busy} onClick={() => void sendRaw()}>
          Send and show reply
        </Button>
        {rawReply && <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-black/50 p-1.5 font-mono text-[10px] text-zinc-400">{rawReply}</pre>}
      </Section>
    </div>
  );
}
