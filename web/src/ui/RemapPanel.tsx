import { useMemo, useState } from 'react';
import { resolveOrder, type PlacedLetter } from '../sign/layout';
import { compactAfterDelete, hopLengths, reverseOrder, suggestOrder, type Pt } from '../sign/remap';
import { useStudio } from '../state/store';
import type { LetterOverride } from '../types';
import { Button } from './controls';

const MM_PER_IN = 25.4;
type Mode = 'view' | 'first' | 'last' | 'extra' | 'wire';

/**
 * Re-map one letter's wiring: say where the first and last LED really are, add LEDs the design lacks,
 * or click the holes in the order they are wired. Saved with the project and used by every test.
 */
export function RemapPanel({ letter, override }: { letter: PlacedLetter; override: LetterOverride | undefined }) {
  const setOverride = useStudio((s) => s.setOverride);
  const resetOverride = useStudio((s) => s.resetOverride);
  const n = letter.def.leds.length;
  const extras = override?.extras ?? [];
  const baseCount = n - extras.length;
  const order = useMemo(() => resolveOrder(n, override), [n, override]);
  const [mode, setMode] = useState<Mode>('view');
  const [first, setFirst] = useState<number | null>(null);
  const [last, setLast] = useState<number | null>(null);
  const [wired, setWired] = useState<number[]>([]);
  const [msg, setMsg] = useState('');

  const pos = useMemo<Pt[]>(
    () => letter.def.leds.map((l, i) => { const p = override?.ledPositions?.[i] ?? l.position; return [p[0], p[1]] as const; }),
    [letter, override],
  );
  const view = useMemo(() => {
    const xs = pos.map((p) => p[0]);
    const ys = pos.map((p) => p[1]);
    const pad = 12;
    const x0 = Math.min(...xs) - pad, x1 = Math.max(...xs) + pad, y0 = Math.min(...ys) - pad, y1 = Math.max(...ys) + pad;
    return { x0, y0, w: Math.max(x1 - x0, 1), h: Math.max(y1 - y0, 1), y1 };
  }, [pos]);
  const chainPos = useMemo(() => { const m = new Map<number, number>(); order.forEach((slot, k) => m.set(slot, k + 1)); return m; }, [order]);
  const hops = useMemo(() => hopLengths(order, pos), [order, pos]);
  const longest = hops.length ? Math.max(...hops) : 0;

  const save = (patch: Partial<LetterOverride>, note: string) => { setOverride(letter.id, patch); setMsg(note); };

  const onHole = (slot: number) => {
    if (mode === 'first') { setFirst(slot); setMode('last'); setMsg(`First LED = hole ${slot + 1}. Now click the LAST LED.`); }
    else if (mode === 'last') { setLast(slot); setMode('view'); setMsg(`Last LED = hole ${slot + 1}. Press "Build order".`); }
    else if (mode === 'wire') {
      if (wired.includes(slot)) return;
      const next = [...wired, slot];
      setWired(next);
      if (next.length === n) { save({ order: next, entryIndex: next[0]!, reversed: false }, 'Order saved.'); setMode('view'); setWired([]); }
    }
  };

  const onSvgClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (mode !== 'extra') return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = view.x0 + ((e.clientX - r.left) / r.width) * view.w;
    const y = view.y1 - ((e.clientY - r.top) / r.height) * view.h;
    const z = letter.def.leds[0]?.position[2] ?? 0;
    const added: [number, number, number] = [Math.round(x * 10) / 10, Math.round(y * 10) / 10, z];
    // New LED is appended to the end of the wiring unless you have set an order, in which case it goes last too.
    save({ extras: [...extras, added], order: [...order, n] }, `Added LED ${n + 1} at the end of the wire. Use "Build order" or hand-wire to put it elsewhere.`);
    setMode('view');
  };

  const build = () => {
    if (first === null || last === null) return setMsg('Pick the first and last LED first.');
    if (first === last) return setMsg('First and last must be different LEDs.');
    try {
      const o = suggestOrder({ pos, first, last });
      save({ order: o, entryIndex: first, reversed: false }, `Order built: ${o.length} LEDs from hole ${first + 1} to hole ${last + 1}. Check it with Walk on the Test tab, or press Save.`);
    } catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
  };

  const removeLastExtra = () => {
    if (!extras.length) return;
    const slot = n - 1;
    const prev = override?.ledPositions ?? {};
    const lp: Record<number, [number, number, number]> = {};
    for (const [k, v] of Object.entries(prev)) if (Number(k) !== slot) lp[Number(k)] = v;
    save({ extras: extras.slice(0, -1), order: compactAfterDelete(order, slot), ledPositions: lp }, 'Removed the last extra LED.');
  };

  const btn = (m: Mode, label: string) => (
    <Button variant={mode === m ? 'primary' : 'default'} onClick={() => { setMode(mode === m ? 'view' : m); setWired([]); }}>{label}</Button>
  );

  return (
    <div className="space-y-2" data-testid="remap">
      <p className="text-[11px] text-zinc-400">
        Letter <b className="font-mono">{letter.char}</b>: {baseCount} designed LEDs{extras.length ? ` + ${extras.length} extra` : ''}. Numbers show the current wiring order (1 = first).
        {override?.order ? ' This letter uses a custom order.' : ''}
      </p>
      <svg
        data-testid="remap-svg"
        viewBox={`${view.x0} 0 ${view.w} ${view.h}`}
        className={`h-48 w-full rounded bg-zinc-950 ${mode === 'extra' ? 'cursor-crosshair' : ''}`}
        onClick={onSvgClick}
      >
        {order.slice(1).map((slot, k) => {
          const a = pos[order[k]!]!, b = pos[slot]!;
          const bad = Math.hypot(a[0] - b[0], a[1] - b[1]) > 4 * MM_PER_IN;
          return <line key={k} x1={a[0]} y1={view.y1 - a[1] + 0} x2={b[0]} y2={view.y1 - b[1]} stroke={bad ? '#f43f5e' : '#52525b'} strokeWidth={bad ? 1.6 : 0.8} />;
        })}
        {pos.map((p, slot) => {
          const isFirst = slot === first, isLast = slot === last, isExtra = slot >= baseCount, w = wired.indexOf(slot);
          const fill = isFirst ? '#22c55e' : isLast ? '#ef4444' : w >= 0 ? '#38bdf8' : isExtra ? '#f59e0b' : '#a1a1aa';
          const label = mode === 'wire' ? (w >= 0 ? String(w + 1) : '') : String(chainPos.get(slot) ?? '');
          return (
            <g key={slot} data-testid={`hole-${slot}`} onClick={(e) => { e.stopPropagation(); onHole(slot); }} className="cursor-pointer">
              <circle cx={p[0]} cy={view.y1 - p[1]} r={5} fill={fill} stroke="#18181b" strokeWidth={0.6} />
              <text x={p[0]} y={view.y1 - p[1] - 7} fontSize={7} textAnchor="middle" fill="#e4e4e7">{label}</text>
            </g>
          );
        })}
      </svg>
      <div className="flex flex-wrap gap-1">
        {btn('first', 'Click FIRST LED')}
        {btn('last', 'Click LAST LED')}
        <Button onClick={build} disabled={first === null || last === null}>Build order</Button>
        {btn('wire', 'Hand-wire: click in order')}
        {btn('extra', 'Add extra LED')}
        <Button onClick={() => save({ order: reverseOrder(order), entryIndex: order[n - 1]!, reversed: false }, 'Direction reversed.')}>Reverse</Button>
        {extras.length > 0 && <Button onClick={removeLastExtra}>Remove last extra</Button>}
        <Button variant="danger" onClick={() => { resetOverride(letter.id); setFirst(null); setLast(null); setMsg('Back to the design order.'); }}>Reset to design</Button>
      </div>
      <p className="text-[11px] text-zinc-500">
        Green = first, red = last, orange = extra LED. {mode === 'extra' ? 'Click on the letter where the extra LED sits.' : mode === 'wire' ? `Click the holes in wiring order (${wired.length}/${n}).` : ''}
      </p>
      <p className={`text-[11px] ${longest > 4 * MM_PER_IN ? 'text-amber-300' : 'text-zinc-400'}`}>Longest hop {longest.toFixed(0)} mm{longest > 4 * MM_PER_IN ? ' (more than 4 in: check the order)' : ''}.</p>
      {msg && <p className="rounded bg-zinc-900 px-2 py-1 text-[11px] text-sky-200" data-testid="remap-msg">{msg}</p>}
    </div>
  );
}
