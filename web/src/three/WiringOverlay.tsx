import { Html, Line } from '@react-three/drei';
import { useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { PixelMap } from '../sign/layout';
import type { HardwareProfile } from '../types';

export const CHANNEL_COLORS = ['#f43f5e', '#22c55e', '#3b82f6', '#eab308', '#a855f7', '#06b6d4', '#f97316', '#ec4899'];

const LIFT = 14; // draw in front of the domes

interface ChannelDrawing {
  id: number;
  color: string;
  label: string;
  labelAt: THREE.Vector3;
  runs: THREE.Vector3[][];
  jumpers: THREE.Vector3[][];
  arrows: { at: THREE.Vector3; dir: THREE.Vector3 }[];
}

function buildDrawings(map: PixelMap, profile: HardwareProfile): ChannelDrawing[] {
  const p = (g: number) => new THREE.Vector3(map.positions[g * 3]!, map.positions[g * 3 + 1]!, map.positions[g * 3 + 2]! + LIFT);
  return map.channels
    .filter((c) => c.count > 0)
    .map((c) => {
      const color = CHANNEL_COLORS[(c.id - 1) % CHANNEL_COLORS.length]!;
      const runs: THREE.Vector3[][] = [];
      const jumpers: THREE.Vector3[][] = [];
      const arrows: ChannelDrawing['arrows'] = [];
      let prevEnd: number | null = null;
      for (const id of c.letterIds) {
        const r = map.letterRanges[id];
        if (!r) continue;
        if (prevEnd !== null) {
          // Letter-to-letter jumper bows out behind the sign.
          const a = p(prevEnd);
          const b = p(r.start);
          const mid = a.clone().lerp(b, 0.5);
          mid.z = -90;
          mid.y -= Math.min(120, a.distanceTo(b) * 0.15);
          jumpers.push(new THREE.CatmullRomCurve3([a, mid, b]).getPoints(24));
        }
        const run: THREE.Vector3[] = [];
        for (let g = r.start; g < r.stop; g++) {
          run.push(p(g));
          if (g > r.start) {
            const a = p(g - 1);
            const b = p(g);
            arrows.push({ at: a.clone().lerp(b, 0.55), dir: b.clone().sub(a).normalize() });
          }
        }
        runs.push(run);
        prevEnd = r.stop - 1;
      }
      const amps = c.count * profile.ampsPerPixel;
      return {
        id: c.id,
        color,
        label: `CH${c.id} · GPIO ${c.gpio} · ${c.count} px · ${amps.toFixed(1)} A max`,
        labelAt: p(c.start),
        runs,
        jumpers,
        arrows,
      };
    });
}

const CONE = new THREE.ConeGeometry(4.5, 12, 8).rotateX(Math.PI / 2); // points +Z before orientation
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _z = new THREE.Vector3(0, 0, 1);
const _s = new THREE.Vector3(1, 1, 1);

function Arrows({ drawings }: { drawings: ChannelDrawing[] }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const all = useMemo(() => drawings.flatMap((d) => d.arrows.map((a) => ({ ...a, color: new THREE.Color(d.color) }))), [drawings]);
  const material = useMemo(() => new THREE.MeshBasicMaterial({ depthTest: false, transparent: true, opacity: 0.95, toneMapped: false }), []);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    all.forEach((a, i) => {
      _q.setFromUnitVectors(_z, a.dir);
      _m.compose(a.at, _q, _s);
      mesh.setMatrixAt(i, _m);
      mesh.setColorAt(i, a.color);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [all]);
  if (!all.length) return null;
  return <instancedMesh key={all.length} ref={ref} args={[CONE, material, all.length]} renderOrder={11} frustumCulled={false} />;
}

export function WiringOverlay({ map, profile }: { map: PixelMap; profile: HardwareProfile }) {
  const drawings = useMemo(() => buildDrawings(map, profile), [map, profile]);
  return (
    <group renderOrder={10}>
      {drawings.map((d) => (
        <group key={d.id}>
          {d.runs.map((run, i) =>
            run.length > 1 ? <Line key={`r${i}`} points={run} color={d.color} lineWidth={2.2} depthTest={false} transparent opacity={0.9} /> : null,
          )}
          {d.jumpers.map((j, i) => (
            <Line key={`j${i}`} points={j} color={d.color} lineWidth={1.6} dashed dashSize={14} gapSize={10} depthTest={false} transparent opacity={0.85} />
          ))}
          <Html position={d.labelAt} center={false} zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
            <div
              className="-translate-y-8 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium text-white shadow"
              style={{ background: d.color }}
            >
              {d.label}
            </div>
          </Html>
        </group>
      ))}
      <Arrows drawings={drawings} />
    </group>
  );
}
