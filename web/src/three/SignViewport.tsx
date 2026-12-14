import { Html, OrbitControls, TransformControls } from '@react-three/drei';
import { Canvas, useThree } from '@react-three/fiber';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import { useEffect, useMemo, useState } from 'react';
import * as THREE from 'three';
import { backdropPosts, type LayoutResult, type PixelMap } from '../sign/layout';
import { useStudio } from '../state/store';
import type { HardwareProfile } from '../types';
import { LedInstances } from './LedInstances';
import { LetterMeshes } from './LetterMeshes';
import { WiringOverlay } from './WiringOverlay';

/** Frames the camera on the sign when the layout's size changes (or on request). */
function CameraFit({ bounds, fitToken }: { bounds: LayoutResult['bounds']; fitToken: number }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const controls = useThree((s) => s.controls) as unknown as { target: THREE.Vector3; update(): void } | null;
  const size = useThree((s) => s.size);
  const key = `${Math.round(bounds.min[0] / 200)}:${Math.round(bounds.max[0] / 200)}:${Math.round(bounds.min[1] / 200)}:${Math.round(bounds.max[1] / 200)}`;
  useEffect(() => {
    const cx = (bounds.min[0] + bounds.max[0]) / 2;
    const cy = (bounds.min[1] + bounds.max[1]) / 2;
    const w = bounds.max[0] - bounds.min[0];
    const h = bounds.max[1] - bounds.min[1];
    const vfov = (camera.fov * Math.PI) / 180;
    const aspect = size.width / Math.max(size.height, 1);
    const dist = Math.max(h / 2 / Math.tan(vfov / 2), w / 2 / (Math.tan(vfov / 2) * aspect)) * 1.15;
    camera.position.set(cx, cy - dist * 0.08, dist);
    camera.near = Math.max(1, dist / 200);
    camera.far = dist * 20;
    camera.updateProjectionMatrix();
    if (controls) {
      controls.target.set(cx, cy, 0);
      controls.update();
    }
  }, [key, fitToken, controls]);
  return null;
}

function Backdrop({ layout }: { layout: LayoutResult }) {
  const settings = useStudio((s) => s.project.layout);
  const posts = useMemo(() => backdropPosts(layout.bounds, settings), [layout.bounds, settings]);
  if (!posts.length) return null;
  const ground = layout.bounds.min[1] - 450;
  const z = -settings.backdrop.depthMm;
  const height = posts[0]!.height;
  const width = posts[posts.length - 1]!.x - posts[0]!.x + 400;
  return (
    <group>
      <mesh position={[0, ground - 5, z]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[width, 1500]} />
        <meshStandardMaterial color="#14161a" roughness={1} />
      </mesh>
      {posts.map((p) => (
        <mesh key={p.x} position={[p.x, ground + p.height / 2, z - 50]}>
          <boxGeometry args={[89, p.height, 89]} />
          <meshStandardMaterial color="#4a3b2c" roughness={0.9} />
        </mesh>
      ))}
      <mesh position={[0, ground + height - 60, z - 50]}>
        <boxGeometry args={[width - 400, 89, 38]} />
        <meshStandardMaterial color="#4a3b2c" roughness={0.9} />
      </mesh>
      <Html position={[posts[0]!.x, ground + height + 60, z]} center style={{ pointerEvents: 'none' }}>
        <div className="whitespace-nowrap rounded bg-zinc-800/80 px-1.5 py-0.5 text-[11px] text-zinc-200">
          {settings.backdrop.postHeightFt} ft posts · {settings.backdrop.postSpacingFt} ft apart
        </div>
      </Html>
    </group>
  );
}

/** Translate gizmo on the selected letter; the offset is committed on release. */
function LetterGizmo({ layout }: { layout: LayoutResult }) {
  const id = useStudio((s) => s.selectedLetterId);
  const scene = useThree((s) => s.scene);
  const setOverride = useStudio((s) => s.setOverride);
  const [obj, setObj] = useState<THREE.Object3D | null>(null);
  const letter = layout.letters.find((l) => l.id === id);
  useEffect(() => {
    setObj(id ? (scene.getObjectByName(`letter:${id}`) ?? null) : null);
  }, [id, scene, layout]);
  if (!obj || !letter) return null;
  return (
    <TransformControls
      object={obj}
      mode="translate"
      size={0.8}
      onMouseUp={() => {
        const o = useStudio.getState().project.overrides[letter.id];
        setOverride(letter.id, {
          dx: Math.round((o?.dx ?? 0) + obj.position.x - letter.position[0]),
          dy: Math.round((o?.dy ?? 0) + obj.position.y - letter.position[1]),
          dz: Math.round((o?.dz ?? 0) + obj.position.z - letter.position[2]),
        });
      }}
    />
  );
}

export function SignViewport({
  layout,
  map,
  profile,
  fitToken,
}: {
  layout: LayoutResult;
  map: PixelMap;
  profile: HardwareProfile;
  fitToken: number;
}) {
  const showWiring = useStudio((s) => s.showWiring);
  const showGizmo = useStudio((s) => s.showGizmo);
  const selectLetter = useStudio((s) => s.selectLetter);
  return (
    <Canvas
      camera={{ fov: 35, position: [0, 0, 6000], near: 10, far: 100000 }}
      dpr={[1, 2]}
      gl={{ antialias: true, powerPreference: 'high-performance' }}
      onPointerMissed={(e) => e.button === 0 && selectLetter(null)}
    >
      <color attach="background" args={['#06070a']} />
      <hemisphereLight args={['#9aa4c0', '#101014', 0.55]} />
      <directionalLight position={[2500, 4000, 6000]} intensity={1.1} />
      <directionalLight position={[-4000, -1500, 3000]} intensity={0.35} />
      <LetterMeshes letters={layout.letters} />
      {map.total > 0 && <LedInstances map={map} />}
      {showWiring && <WiringOverlay map={map} profile={profile} />}
      <Backdrop layout={layout} />
      {showGizmo && <LetterGizmo layout={layout} />}
      <OrbitControls makeDefault enableDamping dampingFactor={0.12} />
      <CameraFit bounds={layout.bounds} fitToken={fitToken} />
      <EffectComposer>
        <Bloom mipmapBlur luminanceThreshold={0.25} luminanceSmoothing={0.2} intensity={1.15} radius={0.7} />
      </EffectComposer>
    </Canvas>
  );
}
