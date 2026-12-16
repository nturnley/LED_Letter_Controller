import { describe, expect, it } from 'vitest';
import { isPrivateIp, probeController } from './deviceMemory';

describe('remembered controller address', () => {
  it('accepts only private LAN addresses', () => {
    for (const ok of ['192.168.10.42', '10.0.0.5', '172.16.1.1', '172.31.255.254']) expect(isPrivateIp(ok), ok).toBe(true);
    for (const bad of ['0.0.0.0', '8.8.8.8', '172.32.0.1', '192.169.1.1', '999.1.1.1', '192.168.1', '192.168.1.1.1', 'wled.local', '', null, 5, '192.168.1.1; evil']) expect(isPrivateIp(bad as never), String(bad)).toBe(false);
  });

  it('never probes a public address', async () => {
    expect(await probeController('8.8.8.8')).toBe('unreachable');
  });
});
