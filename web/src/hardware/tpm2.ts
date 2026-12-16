/** WLED single-byte serial commands that change the UART baud rate at runtime. */
export const BAUD_COMMANDS: Record<number, number> = {
  115200: 0xb0,
  230400: 0xb1,
  460800: 0xb2,
  500000: 0xb3,
  576000: 0xb4,
  921600: 0xb5,
  1000000: 0xb6,
  1500000: 0xb7,
};

export const TPM2_START = 0xc9;
export const TPM2_DATA_FRAME = 0xda;
export const TPM2_END = 0x36;
/** tpm2 carries the payload length in 16 bits. */
export const TPM2_MAX_PAYLOAD = 0xffff;

/**
 * After a dropped byte, WLED reads pixel data as if it were typed commands: 0xB0-0xBF switch the baud rate,
 * `{` starts JSON, and single letters such as `v`, `l`, `t`, `X`, `O` and `?` print or act. 0xC9 starts a frame.
 * At low brightness no pixel byte can be that large, so it never showed; at full brightness it does.
 * Nudge any such value by one step (invisible) so a desync can only garble one frame, never reset the link.
 */
const RISKY = new Set<number>([0x0a, 0x0d, 0x3f, 0x43, 0x4c, 0x4f, 0x52, 0x54, 0x56, 0x58, 0x63, 0x6c, 0x6f, 0x72, 0x74, 0x76, 0x78, 0x7b, 0x7d, 0xc8, 0xc9]);
for (let b = 0xb0; b <= 0xbf; b++) RISKY.add(b);
export function safeByte(v: number): number {
  if (!RISKY.has(v)) return v;
  for (let d = 1; d < 20; d++) {
    if (!RISKY.has(v + d) && v + d <= 255) return v + d;
    if (!RISKY.has(v - d) && v - d >= 0) return v - d;
  }
  return v;
}

/** Build one tpm2 data frame: C9 DA len_hi len_lo <rgb...> 36. */
export function tpm2Packet(rgb: Uint8Array, out?: Uint8Array): Uint8Array {
  const len = rgb.length;
  if (len > TPM2_MAX_PAYLOAD) throw new Error(`tpm2 payload ${len} bytes exceeds ${TPM2_MAX_PAYLOAD}`);
  const packet = out && out.length === len + 5 ? out : new Uint8Array(len + 5);
  packet[0] = TPM2_START;
  packet[1] = TPM2_DATA_FRAME;
  packet[2] = (len >> 8) & 0xff;
  packet[3] = len & 0xff;
  for (let i = 0; i < len; i++) packet[4 + i] = safeByte(rgb[i]!);
  packet[len + 4] = TPM2_END;
  return packet;
}

/** Bytes per second needed to stream `leds` pixels at `fps`, against a UART's usable rate. */
export function streamBudget(leds: number, fps: number, baud: number): { needed: number; available: number; ok: boolean } {
  const needed = (leds * 3 + 5) * fps;
  const available = baud / 10; // 8N1: 10 bits on the wire per byte
  return { needed, available, ok: needed <= available * 0.9 };
}

/** Pick the baud for live streaming: WLED's default rate is enough for small signs. */
export function streamBaud(leds: number): number {
  return leds > 80 ? 921600 : 115200;
}
