import { describe, expect, it } from 'vitest';
import { safeByte, tpm2Packet } from './tpm2';

describe('tpm2 packet', () => {
  it('frames the payload', () => {
    const p = tpm2Packet(Uint8Array.from([1, 2, 3]));
    expect([...p]).toEqual([0xc9, 0xda, 0, 3, 1, 2, 3, 0x36]);
  });

  it('never lets a pixel byte look like a WLED baud command', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    const p = tpm2Packet(all);
    for (const b of p.subarray(4, 4 + 256)) {
      expect(b >= 0xb0 && b <= 0xbf).toBe(false);
      expect([0xc9, 0x7b, 0x76, 0x6c, 0x58, 0x4c].includes(b)).toBe(false);
    }
    expect(safeByte(0x20)).toBe(0x20);
    expect(safeByte(0xff)).toBe(0xff);
    expect(Math.max(...Array.from({ length: 256 }, (_, i) => Math.abs(safeByte(i) - i)))).toBeLessThanOrEqual(9);
  });

  it('reuses an output buffer of the right size', () => {
    const out = new Uint8Array(8);
    expect(tpm2Packet(Uint8Array.from([9, 9, 9]), out)).toBe(out);
  });
});
