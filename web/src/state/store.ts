import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { defaultOverride } from '../sign/layout';
import { blankStep, segState } from '../studio/macros';
import type {
  ChannelConfig,
  ChoreoStep,
  Choreography,
  CustomLetter,
  LayoutSettings,
  LetterOverride,
  LettersManifest,
  SignProject,
} from '../types';
import { getMesh, putMesh, fromBase64, toBase64 } from './meshStore';

export function defaultLayout(): LayoutSettings {
  return {
    mode: 'multirow',
    letterSpacingMm: 40,
    wordSpacingMm: 250,
    lineSpacingMm: 150,
    arcShape: 'catenary',
    sagMm: 250,
    radiusMm: 8000,
    followCurve: true,
    backdrop: { enabled: false, postSpacingFt: 8, postHeightFt: 6, depthMm: 120 },
  };
}

export function defaultChoreo(): Choreography {
  return {
    steps: [
      blankStep('Warm_White', { durationS: 6, fallback: segState({ col: [[255, 170, 80], [0, 0, 0], [0, 0, 0]] }) }),
      blankStep('Candy_Chase', {
        durationS: 8,
        transitionMs: 700,
        fallback: segState({ col: [[255, 0, 0], [255, 255, 255], [0, 160, 0]], fx: 28, sx: 90, ix: 40 }),
      }),
      blankStep('Rainbow', { durationS: 8, transitionMs: 700, fallback: segState({ fx: 9, sx: 100, ix: 60 }) }),
    ],
    grouping: 'letter',
    firstPresetId: 1,
    playlistId: 100,
    playlistName: 'Main_Show',
    repeat: 0,
  };
}

export function newProject(): SignProject {
  return {
    format: 'wledsign',
    version: 1,
    name: 'My LED sign',
    lines: ['MERRY CHRISTMAS', 'EDGEWOOD'],
    layout: defaultLayout(),
    overrides: {},
    hardwareProfileId: 'gledopto-elite-4ch',
    genericChannelCount: 4,
    colorOrder: 1,
    channels: [],
    choreo: defaultChoreo(),
    customLetters: {},
  };
}

export type Panel = 'sign' | 'wiring' | 'studio' | 'hardware' | 'test';

interface StudioState {
  manifest: LettersManifest | null;
  manifestError: string | null;
  project: SignProject;
  panel: Panel;
  selectedLetterId: string | null;
  editLeds: boolean;
  showWiring: boolean;
  showGizmo: boolean;
  selectedStepId: string | null;
  /** Step the preview is currently on (pushed by the engine). */
  liveStep: number;
  playing: boolean;
  importerOpen: boolean;
  setupModalOpen: boolean;

  setManifest(m: LettersManifest | null, error?: string): void;
  setPanel(p: Panel): void;
  update(recipe: (p: SignProject) => SignProject): void;
  setLines(lines: string[]): void;
  setLayout(p: Partial<LayoutSettings>): void;
  setOverride(id: string, p: Partial<LetterOverride>): void;
  resetOverride(id: string): void;
  setChannels(c: ChannelConfig[]): void;
  setChoreo(p: Partial<Choreography>): void;
  updateStep(id: string, recipe: (s: ChoreoStep) => ChoreoStep): void;
  addCustomLetter(c: CustomLetter, bytes: ArrayBuffer): Promise<void>;
  removeCustomLetter(char: string): void;
  selectLetter(id: string | null): void;
  set(p: Partial<Pick<StudioState, 'panel' | 'editLeds' | 'showWiring' | 'showGizmo' | 'selectedStepId' | 'liveStep' | 'playing' | 'importerOpen' | 'setupModalOpen'>>): void;
  loadProject(p: SignProject): void;
}

export const useStudio = create<StudioState>()(
  persist(
    (set, get) => ({
      manifest: null,
      manifestError: null,
      project: newProject(),
      panel: 'sign',
      selectedLetterId: null,
      editLeds: false,
      showWiring: false,
      showGizmo: false,
      selectedStepId: null,
      liveStep: 0,
      playing: true,
      importerOpen: false,
      setupModalOpen: false,

      setManifest: (manifest, error) => set({ manifest, manifestError: error ?? null }),
      setPanel: (panel) => set({ panel }),
      update: (recipe) => set({ project: recipe(get().project) }),
      setLines: (lines) => get().update((p) => ({ ...p, lines })),
      setLayout: (l) => get().update((p) => ({ ...p, layout: { ...p.layout, ...l } })),
      setOverride: (id, o) =>
        get().update((p) => ({ ...p, overrides: { ...p.overrides, [id]: { ...(p.overrides[id] ?? defaultOverride()), ...o } } })),
      resetOverride: (id) =>
        get().update((p) => {
          const overrides = { ...p.overrides };
          delete overrides[id];
          return { ...p, overrides };
        }),
      setChannels: (channels) => get().update((p) => ({ ...p, channels })),
      setChoreo: (c) => get().update((p) => ({ ...p, choreo: { ...p.choreo, ...c } })),
      updateStep: (id, recipe) =>
        get().update((p) => ({ ...p, choreo: { ...p.choreo, steps: p.choreo.steps.map((s) => (s.id === id ? recipe(s) : s)) } })),
      addCustomLetter: async (c, bytes) => {
        await putMesh(c.meshKey, bytes);
        get().update((p) => ({ ...p, customLetters: { ...p.customLetters, [c.char]: c } }));
      },
      removeCustomLetter: (char) =>
        get().update((p) => {
          const customLetters = { ...p.customLetters };
          delete customLetters[char];
          return { ...p, customLetters };
        }),
      selectLetter: (selectedLetterId) => set({ selectedLetterId, editLeds: false }),
      set: (p) => set(p),
      loadProject: (project) => set({ project, selectedLetterId: null, selectedStepId: null, editLeds: false }),
    }),
    {
      name: 'led-letter-studio:project',
      version: 1,
      partialize: (s) => ({ project: s.project, panel: s.panel, showWiring: s.showWiring, showGizmo: s.showGizmo, playing: s.playing }),
      merge: (persisted, current) => {
        const saved = persisted as { project?: SignProject; panel?: unknown; showWiring?: unknown; showGizmo?: unknown; playing?: unknown } | undefined;
        const p = saved?.project;
        const ui = {
          panel: (['sign', 'wiring', 'studio', 'hardware', 'test'] as const).find((x) => x === saved?.panel) ?? current.panel,
          showWiring: typeof saved?.showWiring === 'boolean' ? saved.showWiring : current.showWiring,
          showGizmo: typeof saved?.showGizmo === 'boolean' ? saved.showGizmo : current.showGizmo,
          playing: typeof saved?.playing === 'boolean' ? saved.playing : current.playing,
        };
        if (!p || p.format !== 'wledsign') return { ...current, ...ui };
        // Fill fields added after the save was written.
        const base = newProject();
        return { ...current, ...ui, project: { ...base, ...p, layout: { ...base.layout, ...p.layout, backdrop: { ...base.layout.backdrop, ...p.layout?.backdrop } }, choreo: { ...base.choreo, ...p.choreo } } };
      },
    },
  ),
);

// ---------------------------------------------------------------------------- project files

interface ProjectFile extends SignProject {
  meshes?: Record<string, string>;
}

export async function exportProjectFile(project: SignProject): Promise<Blob> {
  const meshes: Record<string, string> = {};
  for (const c of Object.values(project.customLetters)) {
    const bytes = await getMesh(c.meshKey);
    if (bytes) meshes[c.meshKey] = toBase64(bytes);
  }
  const file: ProjectFile = { ...project, meshes };
  return new Blob([JSON.stringify(file, null, 1)], { type: 'application/json' });
}

export async function importProjectFile(text: string): Promise<SignProject> {
  const data = JSON.parse(text) as ProjectFile;
  if (data.format !== 'wledsign' || data.version !== 1) throw new Error('Not a .wledsign.json project (version 1)');
  for (const [key, b64] of Object.entries(data.meshes ?? {})) await putMesh(key, fromBase64(b64));
  const { meshes: _meshes, ...project } = data;
  const base = newProject();
  return { ...base, ...project, layout: { ...base.layout, ...project.layout }, choreo: { ...base.choreo, ...project.choreo } };
}
