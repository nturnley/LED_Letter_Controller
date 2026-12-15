import { ExternalLink } from 'lucide-react';

export const CH340_DRIVER_URL = 'https://www.wch-ic.com/downloads/CH341SER_EXE.html';

/** Shown under the Connect button: the USB-serial chip on most ESP32 boards needs a Windows driver first. */
export function DriverHelp() {
  return (
    <details className="rounded bg-zinc-900/70 px-2 py-1 text-[11px] text-zinc-400">
      <summary className="cursor-pointer text-zinc-300">Controller not in the list?</summary>
      <ol className="mt-1 list-decimal space-y-1 pl-4">
        <li>
          In Windows, open <b>Device Manager</b>. If you see <b>USB Serial</b> with a warning icon (error 28) and no <b>COM</b> port, the driver is missing.
        </li>
        <li>
          Most boards use a CH340 chip (USB ID 1A86). Right-click it, choose <b>Update driver → Search automatically</b>, or install WCH's official one:
          <a href={CH340_DRIVER_URL} target="_blank" rel="noreferrer" className="ml-1 inline-flex items-center gap-0.5 text-sky-300 underline">
            CH341SER driver <ExternalLink size={10} />
          </a>
        </li>
        <li>
          Unplug and replug the cable (use a data cable, not charge-only). It should now appear as <b>USB-SERIAL CH340 (COMx)</b>.
        </li>
        <li>Close anything else using the port (Arduino IDE, WLED flasher, a serial monitor), then press Connect.</li>
      </ol>
      <p className="mt-1 text-zinc-500">A web page cannot install drivers, which is why this is a one-time step on each PC.</p>
    </details>
  );
}
