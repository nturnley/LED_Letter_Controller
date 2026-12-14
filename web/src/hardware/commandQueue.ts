export interface QueueItem {
  line: string;
  label: string;
  /** Preset saves write to LittleFS; give the ESP32 time before the next line. */
  flash: boolean;
}

export interface QueueOptions {
  /** Wait after each preset save (75-120 ms keeps UART RX and flash writes safe). */
  flashSettleMs: number;
  /** Wait after other lines. */
  lineGapMs: number;
  onProgress?: (done: number, total: number, label: string) => void;
  signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
}

export interface LineWriter {
  /** Resolves once the line has been handed to the port and the write buffer has drained. */
  writeLine(line: string): Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Send lines strictly one at a time with settle delays, reporting progress. */
export async function runQueue(writer: LineWriter, items: QueueItem[], opts: QueueOptions): Promise<void> {
  const sleep = opts.sleep ?? defaultSleep;
  for (let i = 0; i < items.length; i++) {
    if (opts.signal?.aborted) throw new DOMException('Push cancelled', 'AbortError');
    const item = items[i]!;
    if (!item.line.endsWith('\n') || item.line.indexOf('\n') !== item.line.length - 1) {
      throw new Error(`line ${i + 1} must be a single line ending in \\n`);
    }
    opts.onProgress?.(i, items.length, item.label);
    await writer.writeLine(item.line);
    await sleep(item.flash ? opts.flashSettleMs : opts.lineGapMs);
  }
  opts.onProgress?.(items.length, items.length, 'Done');
}
