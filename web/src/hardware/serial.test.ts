import { describe, expect, it } from 'vitest';
import { runQueue, type LineWriter } from './commandQueue';
import { BAUD_COMMANDS, streamBaud, streamBudget, tpm2Packet } from './tpm2';
import { JsonLineTransformer, WebSerialManager } from './webSerial';

describe('tpm2 framing', () => {
  it('wraps RGB bytes as C9 DA len_hi len_lo ... 36', () => {
    const rgb = Uint8Array.from([1, 2, 3, 4, 5, 6]);
    expect([...tpm2Packet(rgb)]).toEqual([0xc9, 0xda, 0x00, 0x06, 1, 2, 3, 4, 5, 6, 0x36]);
  });

  it('writes the length big-endian for large frames', () => {
    const rgb = new Uint8Array(858 * 3); // 2574 = 0x0A0E
    const p = tpm2Packet(rgb);
    expect(p.length).toBe(2574 + 5);
    expect([p[2], p[3]]).toEqual([0x0a, 0x0e]);
    expect(p[p.length - 1]).toBe(0x36);
  });

  it('reuses the output buffer and rejects oversize frames', () => {
    const out = new Uint8Array(8);
    expect(tpm2Packet(Uint8Array.of(9, 9, 9), out)).toBe(out);
    expect(() => tpm2Packet(new Uint8Array(0x10000))).toThrow(/exceeds/);
  });

  it('uses WLED baud commands and escalates above 80 LEDs', () => {
    expect(BAUD_COMMANDS[921600]).toBe(0xb5);
    expect(BAUD_COMMANDS[115200]).toBe(0xb0);
    expect(streamBaud(80)).toBe(115200);
    expect(streamBaud(81)).toBe(921600);
    expect(streamBudget(858, 30, 921600).ok).toBe(true);
    expect(streamBudget(858, 30, 115200).ok).toBe(false);
  });
});

async function collect(chunks: string[]): Promise<string[]> {
  const stream = new ReadableStream<string>({
    start(c) {
      for (const ch of chunks) c.enqueue(ch);
      c.close();
    },
  }).pipeThrough(new TransformStream(new JsonLineTransformer()));
  const out: string[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return out;
    out.push(value);
  }
}

describe('serial line buffering', () => {
  it('splits newline-delimited text across chunk boundaries', async () => {
    expect(await collect(['Baud is no', 'w 921600\r\nhel', 'lo\n'])).toEqual(['Baud is now 921600', 'hello']);
  });

  it('emits a JSON reply as soon as it closes, even without a newline', async () => {
    const reply = '{"state":{"on":true,"seg":[{"n":"a}{b"}]},"info":{"ver":"0.15.0","leds":{"count":858,"maxseg":32}}}';
    const parts = [reply.slice(0, 17), reply.slice(17, 60), reply.slice(60)];
    const out = await collect(['boot noise\n', ...parts, 'tail']);
    expect(out).toEqual(['boot noise', reply, 'tail']);
    expect(JSON.parse(out[1]!).info.leds.count).toBe(858);
  });

  it('keeps newlines inside a pretty-printed JSON object together', async () => {
    expect(await collect(['{\n "a": 1\n}\n'])).toEqual(['{\n "a": 1\n}']);
  });
});

describe('paced command queue', () => {
  it('writes one line at a time with flash-settle delays and progress', async () => {
    const events: string[] = [];
    const writer: LineWriter = { writeLine: async (l) => void events.push(`write ${l.trim()}`) };
    const progress: string[] = [];
    await runQueue(
      writer,
      [
        { line: '{"psave":1}\n', label: 'Saving preset 1 of 2', flash: true },
        { line: '{"psave":100}\n', label: 'Saving preset 2 of 2', flash: true },
        { line: '{"ps":100}\n', label: 'Start', flash: false },
      ],
      {
        flashSettleMs: 110,
        lineGapMs: 25,
        sleep: async (ms) => void events.push(`sleep ${ms}`),
        onProgress: (d, t, label) => progress.push(`${d}/${t} ${label}`),
      },
    );
    expect(events).toEqual(['write {"psave":1}', 'sleep 110', 'write {"psave":100}', 'sleep 110', 'write {"ps":100}', 'sleep 25']);
    expect(progress).toEqual(['0/3 Saving preset 1 of 2', '1/3 Saving preset 2 of 2', '2/3 Start', '3/3 Done']);
  });

  it('refuses multi-line payloads and honours cancel', async () => {
    const writer: LineWriter = { writeLine: async () => undefined };
    await expect(runQueue(writer, [{ line: '{"a":\n1}\n', label: 'x', flash: false }], { flashSettleMs: 0, lineGapMs: 0 })).rejects.toThrow(/single line/);
    const ac = new AbortController();
    ac.abort();
    await expect(runQueue(writer, [{ line: '{}\n', label: 'x', flash: false }], { flashSettleMs: 0, lineGapMs: 0, signal: ac.signal })).rejects.toThrow(/cancelled/);
  });
});

/** In-memory stand-in for a Web Serial port wired to a fake WLED. */
class MockPort {
  opens: number[] = [];
  written: Uint8Array[] = [];
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  private push: ((s: string) => void) | null = null;
  private enc = new TextEncoder();

  async open(o: { baudRate: number }): Promise<void> {
    this.opens.push(o.baudRate);
    this.readable = new ReadableStream<Uint8Array>({
      start: (c) => {
        this.push = (s) => c.enqueue(this.enc.encode(s));
      },
    });
    this.writable = new WritableStream<Uint8Array>({
      write: (chunk) => {
        this.written.push(chunk);
        const text = new TextDecoder().decode(chunk);
        // Fake WLED: answer {"v":true} with state + info, no trailing newline.
        if (text.startsWith('{"v":true}')) setTimeout(() => this.push?.('{"state":{"on":true},"info":{"ver":"0.15.0","leds":{"count":858,"maxseg":32}}}'), 5);
      },
    });
  }

  async setSignals(): Promise<void> {}

  async close(): Promise<void> {
    this.readable = null;
    this.writable = null;
  }
}

describe('WebSerialManager against a mock port', () => {
  it('fetches state/info, switches to 921600 with 0xB5 and back with 0xB0', async () => {
    const port = new MockPort();
    const m = new WebSerialManager();
    m.port = port as unknown as SerialPort;
    await m.open(115200);
    const reply = await m.fetchStateInfo();
    expect(reply.info?.leds?.count).toBe(858);
    expect(new TextDecoder().decode(port.written[0])).toBe('{"v":true}\n');

    await m.switchBaud(921600);
    expect(port.written.at(-1)).toEqual(Uint8Array.of(0xb5));
    expect(m.baud).toBe(921600);
    await m.writeBytes(tpm2Packet(Uint8Array.of(255, 0, 0)));
    expect([...port.written.at(-1)!]).toEqual([0xc9, 0xda, 0, 3, 255, 0, 0, 0x36]);

    await m.switchBaud(115200);
    expect(port.written.at(-1)).toEqual(Uint8Array.of(0xb0));
    expect(port.opens).toEqual([115200, 921600, 115200]);
    await m.close();
  });
});
