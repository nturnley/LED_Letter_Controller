import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { worldToLetter, type PixelMap } from '../sign/layout';
import { engine } from '../sim/engine';
import { useStudio } from '../state/store';

/** 12 mm diffused bullet-pixel dome, pointing +Z. */
function makeDome(): THREE.BufferGeometry {
  const dome = new THREE.SphereGeometry(6, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2);
  dome.rotateX(Math.PI / 2);
  dome.scale(1, 1, 1.35);
  return dome;
}

const DOME = makeDome();
/** HDR gain so lit pixels cross the bloom threshold; floor keeps dark domes visible. */
const GAIN = 2.6;
const FLOOR = 0.035;

const _m = new THREE.Matrix4();
const _plane = new THREE.Plane();
const _hit = new THREE.Vector3();

export function LedInstances({ map }: { map: PixelMap }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const material = useMemo(() => new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false }), []);
  const editLeds = useStudio((s) => s.editLeds);
  const selectedLetterId = useStudio((s) => s.selectedLetterId);
  const setOverride = useStudio((s) => s.setOverride);
  const controls = useThree((s) => s.controls) as unknown as { enabled: boolean } | null;
  const drag = useRef<{ g: number; z: number } | null>(null);

  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    for (let i = 0; i < map.total; i++) {
      _m.makeTranslation(map.positions[i * 3]!, map.positions[i * 3 + 1]!, map.positions[i * 3 + 2]!);
      mesh.setMatrixAt(i, _m);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (!mesh.instanceColor || mesh.instanceColor.count !== map.total) {
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(map.total * 3), 3);
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    mesh.computeBoundingSphere();
  }, [map]);

  useFrame(() => {
    const mesh = ref.current;
    if (!mesh?.instanceColor) return;
    const frame = engine.tick(performance.now());
    const out = mesh.instanceColor.array as Float32Array;
    const n = Math.min(out.length, frame.length);
    for (let i = 0; i < n; i++) out[i] = FLOOR + (frame[i]! / 255) * GAIN;
    mesh.instanceColor.needsUpdate = true;
  });

  const letterIndexOf = (g: number) => map.letters[map.letterOf[g]!];

  const onPointerDown = (e: ThreeEvent<PointerEvent>) => {
    if (!editLeds || e.instanceId === undefined) return;
    const letter = letterIndexOf(e.instanceId);
    if (!letter || letter.id !== selectedLetterId) return;
    e.stopPropagation();
    (e.target as Element | null)?.setPointerCapture?.(e.pointerId);
    drag.current = { g: e.instanceId, z: map.positions[e.instanceId * 3 + 2]! };
    if (controls) controls.enabled = false;
  };

  const onPointerMove = (e: ThreeEvent<PointerEvent>) => {
    const d = drag.current;
    if (!d) return;
    e.stopPropagation();
    _plane.set(new THREE.Vector3(0, 0, 1), -d.z);
    if (!e.ray.intersectPlane(_plane, _hit)) return;
    const letter = letterIndexOf(d.g)!;
    const local = worldToLetter(letter, [_hit.x, _hit.y, d.z]);
    const localIndex = map.localOf[d.g]!;
    const current = useStudio.getState().project.overrides[letter.id]?.ledPositions ?? {};
    setOverride(letter.id, { ledPositions: { ...current, [localIndex]: [round(local[0]), round(local[1]), round(local[2])] } });
  };

  const onPointerUp = (e: ThreeEvent<PointerEvent>) => {
    if (!drag.current) return;
    e.stopPropagation();
    drag.current = null;
    if (controls) controls.enabled = true;
  };

  return (
    <instancedMesh
      key={map.total}
      ref={ref}
      args={[DOME, material, Math.max(map.total, 1)]}
      count={map.total}
      frustumCulled={false}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    />
  );
}

function round(v: number): number {
  return Math.round(v * 10) / 10;
}
