import { useEffect } from 'react';
import { create } from 'zustand';
import { useHardware } from '../hardware/useHardware';
import { serialSupported } from '../hardware/webSerial';
import { forgetController, loadController, onRemembered, probeController, rememberController, type Reach, type RememberedController } from './deviceMemory';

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
  const wifi = remembered ? probeController(remembered.ip) : Promise.resolve<Reach>('unknown');
  let usb = false;
  if (serialSupported()) {
    try {
      const ports = await navigator.serial.getPorts();
      if (ports.length) {
        await useHardware.getState().reconnect();
        usb = true;
      }
    } catch (e) {
      useControllerLink.setState({ detail: `USB: ${e instanceof Error ? e.message : String(e)}` });
    }
  }
  const reach = await wifi;
  const ip = useHardware.getState().info?.ip;
  useControllerLink.setState({
    reach,
    auto: usb ? 'usb' : reach === 'reachable' ? 'wifi' : 'none',
    detail: usb
      ? `Connected over USB${ip ? ` · Wi-Fi ${ip}` : ''}`
      : reach === 'reachable'
        ? `Found the controller on Wi-Fi at ${remembered!.ip}`
        : remembered
          ? reach === 'blocked'
            ? `Remembered ${remembered.ip}. This https page cannot open it directly (browser rule); plug in USB or use the bridge.`
            : `Remembered ${remembered.ip}, but it did not answer.`
          : 'No controller remembered yet. Connect over USB once and set up Wi-Fi.',
  });
}

export function useAutoConnect(): void {
  useEffect(() => {
    void autoConnect();
  }, []);
}
