import { Eye, EyeOff, RefreshCw, Wifi } from 'lucide-react';
import { useControllerLink } from '../state/autoConnect';
import { useState } from 'react';
import { ImprovClient, type WifiNetwork } from '../hardware/improv';
import { serial, useHardware } from '../hardware/useHardware';
import { Button, Field, Section } from './controls';

const client = new ImprovClient(serial);

const inputClass = 'w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 placeholder:text-zinc-600';

function bars(rssi: number): string {
  return rssi > -55 ? '▂▄▆█' : rssi > -67 ? '▂▄▆' : rssi > -78 ? '▂▄' : '▂';
}

/** Gives the connected controller its Wi-Fi network over the USB cable (Improv serial). */
export function WifiPanel() {
  const hw = useHardware();
  const [networks, setNetworks] = useState<WifiNetwork[]>([]);
  const [ssid, setSsid] = useState('');
  const [password, setPassword] = useState('');
  const [reveal, setReveal] = useState(false);
  const [working, setWorking] = useState<null | 'scan' | 'join'>(null);
  const [message, setMessage] = useState<{ kind: 'info' | 'ok' | 'error'; text: string } | null>(null);
  const [urls, setUrls] = useState<string[]>([]);

  const disabled = !hw.connected || hw.streaming || hw.busy || working !== null;
  const remembered = useControllerLink((c) => c.remembered);
  const forget = useControllerLink((c) => c.forget);
  const autoDetail = useControllerLink((c) => c.detail);
  const knownIp = hw.info?.ip && hw.info.ip !== '0.0.0.0' ? hw.info.ip : null;

  const scan = async () => {
    setWorking('scan');
    setMessage({ kind: 'info', text: 'Scanning for 2.4 GHz networks…' });
    try {
      const list = await client.scan();
      setNetworks(list);
      setMessage({ kind: 'info', text: list.length ? `Found ${list.length} network${list.length === 1 ? '' : 's'}.` : 'No networks found. Type the name instead.' });
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setWorking(null);
    }
  };

  const join = async () => {
    setWorking('join');
    setUrls([]);
    setMessage({ kind: 'info', text: 'Sending the network to the controller…' });
    try {
      const result = await client.provision(ssid.trim(), password, (s) =>
        setMessage({ kind: 'info', text: s === 'connecting' ? `Joining “${ssid.trim()}”…` : 'Joined. Waiting for its address…' }),
      );
      setUrls(result.filter((u) => /^https?:\/\//i.test(u)));
      const ip = result.map((u) => /(\d{1,3}(?:\.\d{1,3}){3})/.exec(u)?.[1]).find(Boolean);
      if (ip) useControllerLink.getState().remember({ ip });
      setMessage({ kind: 'ok', text: result.length ? 'The controller joined the network.' : 'The controller joined the network (no address reported).' });
      setPassword('');
      void hw.refreshInfo();
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setWorking(null);
    }
  };

  return (
    <Section title="Wi-Fi on the controller">
      <div data-testid="wifi" className="space-y-2">
      {!hw.connected && <p className="text-[11px] text-zinc-500">Only needed to give the controller a new Wi-Fi network: plug it in over USB (Hardware tab → USB cable) once. Normal use needs no cable.</p>}
      {hw.connected && (
        <p className="text-[11px] text-zinc-400">
          {knownIp ? (
            <>
              Currently on Wi-Fi at <b>{knownIp}</b>
              {hw.info?.wifi?.signal !== undefined && ` · signal ${hw.info.wifi.signal}%`}
            </>
          ) : (
            'Not on a Wi-Fi network (or running its own access point).'
          )}
        </p>
      )}
      {remembered && (
        <p className="text-[11px] text-zinc-400" data-testid="remembered">
          Remembered controller: <b>{remembered.ip}</b>{remembered.name ? ` (${remembered.name})` : ''} · tried first on every visit.{' '}
          <button type="button" className="underline hover:text-white" onClick={() => forget()}>Forget</button>
          {autoDetail && <span className="block text-zinc-500">{autoDetail}</span>}
        </p>
      )}
      <div className="flex items-center gap-1">
        <Button disabled={disabled} onClick={() => void scan()}>
          <RefreshCw size={12} className={working === 'scan' ? 'animate-spin' : ''} /> Scan
        </Button>
        {networks.length > 0 && (
          <select
            className={inputClass}
            value={networks.some((n) => n.ssid === ssid) ? ssid : ''}
            disabled={disabled}
            onChange={(e) => e.target.value && setSsid(e.target.value)}
          >
            <option value="">Pick a network…</option>
            {networks.map((n) => (
              <option key={n.ssid} value={n.ssid}>
                {bars(n.rssi)} {n.ssid}
                {n.secured ? '' : ' (open)'}
              </option>
            ))}
          </select>
        )}
      </div>
      <Field label="Network name">
        <input className={inputClass} value={ssid} disabled={disabled} maxLength={32} autoComplete="off" spellCheck={false} placeholder="Wi-Fi name" onChange={(e) => setSsid(e.target.value)} />
      </Field>
      <Field label="Password" hint="Sent over the USB cable only; never saved by this app">
        <div className="flex gap-1">
          <input
            className={inputClass}
            type={reveal ? 'text' : 'password'}
            value={password}
            disabled={disabled}
            maxLength={63}
            autoComplete="new-password"
            placeholder="Leave empty for an open network"
            onChange={(e) => setPassword(e.target.value)}
          />
          <Button onClick={() => setReveal((r) => !r)} title={reveal ? 'Hide password' : 'Show password'}>
            {reveal ? <EyeOff size={12} /> : <Eye size={12} />}
          </Button>
        </div>
      </Field>
      <Button variant="primary" disabled={disabled || !ssid.trim()} onClick={() => void join()}>
        <Wifi size={13} /> {working === 'join' ? 'Connecting…' : 'Send to controller'}
      </Button>
      {message && (
        <p className={`rounded px-2 py-1 text-[11px] ${message.kind === 'error' ? 'bg-rose-950/70 text-rose-200' : message.kind === 'ok' ? 'bg-emerald-950/60 text-emerald-200' : 'bg-zinc-900 text-zinc-300'}`}>
          {message.text}
        </p>
      )}
      {urls.map((u) => (
        <a key={u} href={u} target="_blank" rel="noreferrer" className="block text-[11px] text-sky-300 underline">
          Open {u}
        </a>
      ))}
      <p className="text-[10px] text-zinc-600">
        Only 2.4 GHz networks work. This page is https, so a browser may block live control of the controller over http; use the link above to open its own page.
      </p>
      </div>
    </Section>
  );
}
