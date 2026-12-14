import { useMemo } from 'react';
import { resolveProfile } from '../hardware/profiles';
import { buildPixelMap, layoutSign, reconcileChannels, type LayoutResult, type PixelMap } from '../sign/layout';
import type { HardwareProfile } from '../types';
import { useStudio } from './store';

export interface SignModel {
  layout: LayoutResult;
  profile: HardwareProfile;
  map: PixelMap;
}

const EMPTY_MANIFEST = { version: '1.0.0', units: 'mm' as const, letters: {} };

/** Layout, hardware profile and global pixel map derived from the project. */
export function useSignModel(): SignModel {
  const manifest = useStudio((s) => s.manifest);
  const p = useStudio((s) => s.project);
  const layout = useMemo(
    () => layoutSign(p.lines, p.layout, manifest ?? EMPTY_MANIFEST, p.customLetters, p.overrides, import.meta.env.BASE_URL),
    [p.lines, p.layout, manifest, p.customLetters, p.overrides],
  );
  const profile = useMemo(
    () => resolveProfile(p.hardwareProfileId, p.genericChannelCount, p.colorOrder),
    [p.hardwareProfileId, p.genericChannelCount, p.colorOrder],
  );
  const channels = useMemo(() => reconcileChannels(p.channels, layout.letters, profile.gpios), [p.channels, layout.letters, profile.gpios]);
  const map = useMemo(() => buildPixelMap(layout.letters, channels, p.overrides), [layout.letters, channels, p.overrides]);
  return { layout, profile, map };
}
