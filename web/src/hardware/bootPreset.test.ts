import { describe, expect, it } from 'vitest';
import { setBootPreset } from './bootPreset';

const resp = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;

describe('boot preset client', () => {
  it('refuses a missing or public address without any network call', async () => {
    const fetchFn = (() => { throw new Error('should not be called'); }) as unknown as typeof fetch;
    expect((await setBootPreset('', 5, fetchFn)).ok).toBe(false);
    expect((await setBootPreset('8.8.8.8', 5, fetchFn)).ok).toBe(false);
    expect((await setBootPreset('192.168.1.5', 0, fetchFn)).ok).toBe(false);
  });

  it('falls back to the bridge, then to instructions when nothing is reachable', async () => {
    const calls: string[] = [];
    const bridge = (async (url: string) => { calls.push(String(url)); return resp({ result: { verified: true, bootPreset: 5 } }); }) as unknown as typeof fetch;
    const ok = await setBootPreset('192.168.1.5', 5, bridge);
    expect(ok).toMatchObject({ ok: true });
    expect(calls.some((u) => u.includes('/app/boot-preset'))).toBe(true);
    const down = (async () => { throw new Error('nope'); }) as unknown as typeof fetch;
    const r = await setBootPreset('192.168.1.5', 5, down);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/Apply preset at boot/);
  });

  it('reports a bridge error as-is', async () => {
    const bad = (async () => resp({ error: 'preset 5 is not stored on the controller yet' })) as unknown as typeof fetch;
    expect((await setBootPreset('192.168.1.5', 5, bad)).message).toMatch(/not stored/);
  });
});
