import { useGLTF } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import { Suspense, useEffect, useMemo, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import type { PlacedLetter } from '../sign/layout';
import { getMesh } from '../state/meshStore';
import { useStudio } from '../state/store';
import type { CustomLetter } from '../types';

/** Dark matte PETG channel tray. */
const shellMaterial = new THREE.MeshStandardMaterial({ color: '#1d1e23', roughness: 0.82, metalness: 0.02 });
const selectedMaterial = new THREE.MeshStandardMaterial({ color: '#3a3d4a', roughness: 0.7, metalness: 0.05, emissive: '#1b2a55', emissiveIntensity: 0.6 });

function geometriesOf(root: THREE.Object3D): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [];
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      const g = m.geometry.clone();
      g.applyMatrix4(m.matrixWorld);
      if (!g.getAttribute('normal')) g.computeVertexNormals();
      out.push(g);
    }
  });
  return out;
}

function GlbBody({ url, selected }: { url: string; selected: boolean }) {
  const { scene } = useGLTF(url);
  const geoms = useMemo(() => geometriesOf(scene), [scene]);
  return (
    <>
      {geoms.map((g, i) => (
        <mesh key={i} geometry={g} material={selected ? selectedMaterial : shellMaterial} castShadow receiveShadow />
      ))}
    </>
  );
}

const customGeomCache = new Map<string, Promise<THREE.BufferGeometry[]>>();

export async function parseMesh(bytes: ArrayBuffer, type: 'stl' | 'glb'): Promise<THREE.BufferGeometry[]> {
  if (type === 'stl') {
    const g = new STLLoader().parse(bytes);
    g.computeVertexNormals();
    return [g];
  }
  const gltf = await new GLTFLoader().parseAsync(bytes, '');
  return geometriesOf(gltf.scene);
}

function loadCustom(c: CustomLetter): Promise<THREE.BufferGeometry[]> {
  let p = customGeomCache.get(c.meshKey);
  if (!p) {
    p = getMesh(c.meshKey).then(async (bytes) => {
      if (!bytes) return [];
      return parseMesh(bytes, c.meshType);
    });
    customGeomCache.set(c.meshKey, p);
  }
  return p;
}

function CustomBody({ letter, selected }: { letter: CustomLetter; selected: boolean }) {
  const [geoms, setGeoms] = useState<THREE.BufferGeometry[]>([]);
  useEffect(() => {
    let live = true;
    void loadCustom(letter).then((g) => live && setGeoms(g));
    return () => {
      live = false;
    };
  }, [letter]);
  return (
    <group scale={letter.scale} position={letter.offset}>
      {geoms.map((g, i) => (
        <mesh key={i} geometry={g} material={selected ? selectedMaterial : shellMaterial} />
      ))}
    </group>
  );
}

function LetterMesh({ letter, selected }: { letter: PlacedLetter; selected: boolean }) {
  const selectLetter = useStudio((s) => s.selectLetter);
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    selectLetter(letter.id);
  };
  return (
    <group name={`letter:${letter.id}`} position={letter.position} rotation={[0, 0, letter.rotZ]} onClick={onClick}>
      {letter.def.custom ? (
        <CustomBody letter={letter.def.custom} selected={selected} />
      ) : letter.def.glbUrl ? (
        <Suspense fallback={null}>
          <GlbBody url={letter.def.glbUrl} selected={selected} />
        </Suspense>
      ) : null}
    </group>
  );
}

export function LetterMeshes({ letters }: { letters: PlacedLetter[] }) {
  const selected = useStudio((s) => s.selectedLetterId);
  return (
    <>
      {letters.map((l) => (
        <LetterMesh key={l.id} letter={l} selected={l.id === selected} />
      ))}
    </>
  );
}
