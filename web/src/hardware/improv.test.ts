import { describe, expect, it } from 'vitest';
import { buildPacket, buildRpc, Command, ImprovClient, ImprovParser, PacketType, parseResult } from './improv';

const enc = new TextEncoder();

function result(command: number, strings: string[]): Uint8Array {
  const body: number[] = [];
  for (const s of strings) body.push(enc.encode(s).length, ...enc.encode(s));
  return buildPacket(PacketType.RpcResult, Uint8Array.from([command, body.length, ...body]));
}

describe('Improv framing', () => {
  it('builds the documented wifi-settings packet with a checksum', () => {
    const p = buildRpc(Command.WifiSettings, ['ab', 'xyz']);
    expect(new TextDecoder().decode(p.subarray(0, 6))).toBe('IMPROV');
    expect([...p.subarray(6, 9)]).toEqual([1, PacketType.Rpc, 9]);
    expect([...p.subarray(9, 18)]).toEqual([Command.WifiSettings, 7, 2, 0x61, 0x62, 3, 0x78, 0x79, 0x7a]);
    expect(p[p.length - 1]).toBe(p.subarray(0, p.length - 1).reduce((a, b) => (a + b) & 0xff, 0));
  });

  it('rejects credentials that cannot fit one packet', () => {
    expect(() => buildRpc(Command.WifiSettings, ['a'.repeat(32), 'b'.repeat(250)])).toThrow(/too long/);
  });

  it('parses packets out of noisy, chunked serial output and resyncs after corruption', () => {
    const good = result(Command.GetDeviceInfo, ['WLED', '0.15.0', 'esp32', 'wled-sign']);
    const bad = Uint8Array.from(good);
    bad[bad.length - 1] = ~bad[bad.length - 1]! & 0xff;
    const stream = Uint8Array.from([...enc.encode('boot log\nIMPR'), ...bad, ...enc.encode('noise'), ...good]);
    const parser = new ImprovParser();
    const out = [...parser.push(stream.subarray(0, 20)), ...parser.push(stream.subarray(20, 55)), ...parser.push(stream.subarray(55))];
    expect(out).toHaveLength(1);
    expect(parseResult(out[0]!.data)).toEqual({ command: Command.GetDeviceInfo, strings: ['WLED', '0.15.0', 'esp32', 'wled-sign'] });
  });
});

/** A transport whose replies are scripted per written command. */
function fakeTransport(reply: (written: Uint8Array) => Uint8Array[]) {
  const listeners = new Set<(b: Uint8Array) => void>();
  const written: Uint8Array[] = [];
  return {
    written,
    onBytes(fn: (b: Uint8Array) => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async writeBytes(b: Uint8Array) {
      written.push(b);
      queueMicrotask(() => {
        for (const r of reply(b)) for (const fn of [...listeners]) fn(r);
      });
    },
  };
}

describe('ImprovClient', () => {
  it('provisions and returns the reported address', async () => {
    const t = fakeTransport(() => [
      buildPacket(PacketType.CurrentState, Uint8Array.of(0x03)),
      buildPacket(PacketType.CurrentState, Uint8Array.of(0x04)),
      result(Command.WifiSettings, ['http://192.168.1.50']),
    ]);
    const states: string[] = [];
    const urls = await new ImprovClient(t).provision('Home', 'pw', (s) => states.push(s));
    expect(urls).toEqual(['http://192.168.1.50']);
    expect(states).toEqual(['connecting', 'connected']);
    expect(t.written[0]).toEqual(buildRpc(Command.WifiSettings, ['Home', 'pw']));
  });

  it('turns an unable-to-connect error into a readable message', async () => {
    const t = fakeTransport(() => [buildPacket(PacketType.ErrorState, Uint8Array.of(0x03))]);
    await expect(new ImprovClient(t).provision('Home', 'wrong')).rejects.toThrow(/could not join/);
  });

  it('scans: dedupes by name, keeps the strongest, sorts, and ends on the empty packet', async () => {
    const t = fakeTransport(() => [
      result(Command.GetWifiNetworks, ['Cafe', '-80', 'YES']),
      result(Command.GetWifiNetworks, ['Home', '-50', 'YES']),
      result(Command.GetWifiNetworks, ['Cafe', '-60', 'YES']),
      result(Command.GetWifiNetworks, ['Guest', '-70', 'NO']),
      buildPacket(PacketType.RpcResult, Uint8Array.of(Command.GetWifiNetworks, 0)),
    ]);
    expect(await new ImprovClient(t).scan()).toEqual([
      { ssid: 'Home', rssi: -50, secured: true },
      { ssid: 'Cafe', rssi: -60, secured: true },
      { ssid: 'Guest', rssi: -70, secured: false },
    ]);
  });

  it('times out with guidance when nothing answers', async () => {
    const t = fakeTransport(() => []);
    await expect(new ImprovClient(t).getDeviceInfo(30)).rejects.toThrow(/WLED 0.13/);
  });
});
