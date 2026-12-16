import { useEffect } from 'react';
import { create } from 'zustand';
import { useHardware } from '../hardware/useHardware';
import { forgetController, loadController, onRemembered, rememberController, type Reach, type RememberedController } from './deviceMemory';

interface ControllerLink {
  remembered: RememberedController | null;
  reach: Reach;
  /** What the automatic connect did on page load. */
  auto: 'idle' | 'trying' | 'usb' | 'wifi' | 'none';
  detail: string;
  remember(c: { ip: string; name?: string; mac?: string }): void;
  forget(): void;
}

export const useControllerLink = create<ControllerLink>()((set) => ({
  remembered: loadController(),
  reach: 'unknown',
  auto: 'idle',
  detail: '',
  remember: (c) => {
    if (rememberController(c)) set({ remembered: loadController() });
  },
  forget: () => {
    forgetController();
    set({ remembered: null, reach: 'unknown', auto: 'idle', detail: '' });
  },
}));

onRemembered(() => useControllerLink.setState({ remembered: loadController() }));

let started = false;

/**
 * On page load: reopen the USB port the browser already granted (no click), and check the remembered
 * Wi-Fi address. Never throws and never blocks the UI.
 */
export async function autoConnect(): Promise<void> {
  if (started) return;
  started = true;
  const link = useControllerLink.getState();
  useControllerLink.setState({ auto: 'trying', detail: 'Looking for the controller…' });
  const remembered = link.remembered;
  if (!remembered) {
    useControllerLink.setState({ auto: 'none', detail: 'No controller remembered yet. Connect over USB once to set up Wi-Fi, or type its address on the Hardware tab.' });
    return;
  }
  // Wi-Fi only. The USB port is never opened by itself: it is only for first-time Wi-Fi setup.
  try {
    await useHardware.getState().connectNet(remembered.ip);
    useControllerLink.setState({ reach: 'reachable', auto: 'wifi', detail: `Connected over Wi-Fi to ${remembered.ip}` });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    useControllerLink.setState({
      reach: 'unreachable',
      auto: 'none',
      detail: /bridge/i.test(msg)
        ? `Remembered ${remembered.ip}, but the local bridge is not running. Start it: node tools/mcp-bridge/bridge.js serve`
        : `Remembered ${remembered.ip}, but it did not answer. Is it powered on?`,
    });
  }
}

export function useAutoConnect(): void {
  useEffect(() => {
    void autoConnect();
  }, []);
}
