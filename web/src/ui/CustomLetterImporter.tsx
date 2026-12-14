import { OrbitControls } from '@react-three/drei';
import { Canvas, type ThreeEvent } from '@react-three/fiber';
import { Upload, Wand2, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import * as THREE from 'three';
import { parseMesh } from '../three/LetterMeshes';
import { useStudio } from '../state/store';
import type { ManifestLed, Vec3 } from '../types';
import { Button, Field, NumberInput } from './controls';

interface Loaded {
  name: string;
  bytes: ArrayBuffer;
  type: 'stl' | 'glb';
  geoms: THREE.BufferGeometry[];
  box: THREE.Box3;
}

/** Order points into a short wiring path: nearest neighbour from the bottom-left point. */
export function chainOrder(points: Vec3[]): Vec3[] {
  if (!points.length) return [];
  const left = [...points];
  left.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const out: Vec3[] = [left.shift()!];
  while (left.length) {
    const last = out[out.length - 1]!;
    let best = 0;
    let bestD = Infinity;
    left.forEach((p, i) => {
      const d = (p[0] - last[0]) ** 2 + (p[1] - last[1]) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    out.push(left.splice(best, 1)[0]!);
  }
  return out;
}

const DOT = new THREE.SphereGeometry(6, 12, 8);

export function CustomLetterImporter() {
  const open = useStudio((s) => s.importerOpen);
  const set = useStudio((s) => s.set);
  const addCustomLetter = useStudio((s) => s.addCustomLetter);
  const existing = useStudio((s) => s.project.customLetters);
  const manifest = useStudio((s) => s.manifest);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [scale, setScale] = useState(1);
  const [char, setChar] = useState('&');
  const [label, setLabel] = useState('Custom');
  const [spacing, setSpacing] = useState(60);
  const [leds, setLeds] = useState<Vec3[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Centre on XY, rear face at Z = 0, in mm.
  const offset = useMemo<Vec3>(() => {
    if (!loaded) return [0, 0, 0];
    const b = loaded.box;
    return [-((b.min.x + b.max.x) / 2) * scale, -((b.min.y + b.max.y) / 2) * scale, -b.min.z * scale];
  }, [loaded, scale]);
  const dims = loaded ? loaded.box.getSize(new THREE.Vector3()).multiplyScalar(scale) : null;

  if (!open) return null;

  const onFile = async (f: File) => {
    setError(null);
    const lower = f.name.toLowerCase();
    const type = lower.endsWith('.stl') ? 'stl' : lower.endsWith('.glb') ? 'glb' : null;
    if (!type) return setError('Choose a .stl or .glb file');
    try {
      const bytes = await f.arrayBuffer();
      const geoms = await parseMesh(bytes, type);
      if (!geoms.length) throw new Error('No mesh found in the file');
      const box = new THREE.Box3();
      for (const g of geoms) {
        g.computeBoundingBox();
        box.union(g.boundingBox!);
      }
      const size = box.getSize(new THREE.Vector3());
      // A model under 2 units across was almost certainly exported in metres.
      setScale(Math.max(size.x, size.y) < 2 ? 1000 : 1);
      setLoaded({ name: f.name, bytes, type, geoms, box });
      setLeds([]);
      setLabel(f.name.replace(/\.(stl|glb)$/i, ''));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const autoPlace = () => {
    if (!loaded || !dims) return;
    const meshes = loaded.geoms.map((g) => {
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      m.scale.setScalar(scale);
      m.position.set(...offset);
      m.updateMatrixWorld(true);
      return m;
    });
    const ray = new THREE.Raycaster();
    const hits: Vec3[] = [];
    const halfX = dims.x / 2;
    const halfY = dims.y / 2;
    for (let x = -halfX + spacing / 2; x < halfX; x += spacing) {
      for (let y = -halfY + spacing / 2; y < halfY; y += spacing) {
        ray.set(new THREE.Vector3(x, y, dims.z + 100), new THREE.Vector3(0, 0, -1));
        const hit = ray.intersectObjects(meshes, false)[0];
        if (hit) hits.push([Math.round(hit.point.x * 10) / 10, Math.round(hit.point.y * 10) / 10, Math.round(hit.point.z * 10) / 10]);
      }
    }
    // Channel letters: prefer the base web inside the walls over the wall tops.
    const low = hits.filter((h) => h[2] < dims.z - 2);
    const chosen = low.length >= hits.length * 0.3 ? low : hits;
    setLeds(chainOrder(chosen));
  };

  const addLed = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (e.delta > 4) return; // was an orbit drag
    const p = e.point;
    setLeds((l) => [...l, [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10, Math.round(p.z * 10) / 10]]);
  };

  const taken = !!manifest?.letters[char.toUpperCase()] && !existing[char];
  const save = async () => {
    if (!loaded || !dims || !leds.length || !char) return;
    const ledList: ManifestLed[] = leds.map((p, i) => ({ localIndex: i, position: p, normal: [0, 0, 1], contourGroup: 'outer' }));
    await addCustomLetter(
      {
        char,
        label,
        meshKey: `mesh-${Date.now().toString(36)}`,
        meshType: loaded.type,
        dimensionsMm: { width: dims.x, height: dims.y, depth: dims.z },
        offset,
        scale,
        leds: ledList,
      },
      loaded.bytes,
    );
    set({ importerOpen: false });
    setLoaded(null);
    setLeds([]);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="flex h-[85vh] w-full max-w-5xl flex-col rounded-lg border border-zinc-700 bg-zinc-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-2">
          <h2 className="text-sm font-semibold">Import a custom letter</h2>
          <Button variant="ghost" onClick={() => set({ importerOpen: false })}>
            <X size={16} />
          </Button>
        </div>
        <div className="flex min-h-0 flex-1">
          <div
            className="relative flex-1 bg-black"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files[0];
              if (f) void onFile(f);
            }}
          >
            {loaded ? (
              <Canvas camera={{ position: [0, 0, Math.max(dims!.x, dims!.y) * 1.6], fov: 40, near: 1, far: 100000 }}>
                <color attach="background" args={['#0a0a0d']} />
                <hemisphereLight args={['#aab', '#111', 0.8]} />
                <directionalLight position={[300, 500, 900]} intensity={1} />
                <group position={offset} scale={scale}>
                  {loaded.geoms.map((g, i) => (
                    <mesh key={i} geometry={g} onClick={addLed}>
                      <meshStandardMaterial color="#2b2d34" roughness={0.8} />
                    </mesh>
                  ))}
                </group>
                {leds.map((p, i) => (
                  <mesh
                    key={i}
                    geometry={DOT}
                    position={p}
                    onClick={(e) => {
                      e.stopPropagation();
                      setLeds((l) => l.filter((_, k) => k !== i));
                    }}
                  >
                    <meshBasicMaterial color={i === 0 ? '#22c55e' : i === leds.length - 1 ? '#3b82f6' : '#fbbf24'} />
                  </mesh>
                ))}
                <OrbitControls makeDefault />
              </Canvas>
            ) : (
              <label className="flex h-full cursor-pointer flex-col items-center justify-center gap-2 text-zinc-400">
                <Upload size={28} />
                <span className="text-sm">Drop a .stl or .glb here, or click to choose</span>
                <input type="file" accept=".stl,.glb" className="hidden" onChange={(e) => e.target.files?.[0] && void onFile(e.target.files[0])} />
              </label>
            )}
          </div>
          <div className="w-72 space-y-2 overflow-y-auto border-l border-zinc-800 p-3 text-xs">
            {error && <p className="rounded bg-rose-950 px-2 py-1 text-rose-200">{error}</p>}
            <Field label="Character in sign text">
              <input className="w-12 rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-center font-mono" maxLength={2} value={char} onChange={(e) => setChar(Array.from(e.target.value).slice(-1).join(''))} />
            </Field>
            {taken && <p className="text-amber-300">“{char}” replaces the built-in letter.</p>}
            <Field label="Name">
              <input className="w-36 rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5" value={label} onChange={(e) => setLabel(e.target.value)} />
            </Field>
            {loaded && dims && (
              <>
                <Field label="Scale to mm">
                  <NumberInput value={scale} step={0.1} min={0.001} max={10000} onChange={setScale} />
                </Field>
                <p className="text-zinc-400">
                  {dims.x.toFixed(0)} × {dims.y.toFixed(0)} × {dims.z.toFixed(0)} mm
                </p>
                <p className="text-zinc-400">Click the model to add an LED; click an LED to remove it. LEDs are wired in the order you add them (green first, blue last).</p>
                <Field label="Auto spacing">
                  <NumberInput value={spacing} min={10} max={500} onChange={setSpacing} suffix="mm" />
                </Field>
                <div className="flex gap-1">
                  <Button onClick={autoPlace}>
                    <Wand2 size={12} /> Auto-place
                  </Button>
                  <Button onClick={() => setLeds(chainOrder(leds))} disabled={leds.length < 3}>
                    Re-order path
                  </Button>
                  <Button variant="ghost" onClick={() => setLeds([])} disabled={!leds.length}>
                    Clear
                  </Button>
                </div>
                <p className="text-zinc-300">{leds.length} LEDs</p>
              </>
            )}
            <Button variant="primary" className="w-full" disabled={!loaded || !leds.length || !char} onClick={() => void save()}>
              Add to project
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
