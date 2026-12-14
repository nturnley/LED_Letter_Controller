# LED Letter Studio

A browser-based 3D studio for marquee LED letter signs driven by a stock
[WLED](https://kno.wled.ge/) ESP32 controller. Lay out words in 3D, map letters
to controller outputs, choreograph per-letter effects, preview them at 60 fps,
and push the show to the controller over USB with the Web Serial API.

**Live:** <https://nturnley.github.io/LED_Letter_Controller/>. Use Chrome or Edge
for USB; every other browser gets the full editor and file downloads.

## What it does

- **Sign builder.** Type one or more lines. Letters come from real 3D models of
  16-inch, 25 mm-deep channel letters with every LED hole's exact position.
  Layouts: straight, multi-row, or hung on a catenary or circular arc, with
  optional fence posts for scale. Each letter can be moved by gizmo or by number.
- **Wiring.** Assign letters to the controller's outputs (default: GLEDOPTO
  Elite 4-channel, GPIO 16 / 12 / 4 / 2; or a generic 1–8 output ESP32) and drag
  to reorder each daisy chain. The wiring overlay draws every pixel-to-pixel hop,
  letter jumpers, pixel counts and current per channel. Per letter you can set
  the wiring start pixel, flip direction, or drag individual LED nodes.
- **Studio.** Each letter (or word) becomes a WLED segment with on/off,
  brightness, three colours, effect, speed, intensity, palette, reverse and
  mirror. Steps become WLED presets and the timeline becomes a playlist.
  One-click macros: typewriter, marquee, word pulse, and spatial sweeps that use
  the real 3D LED positions (via `ledmap1.json`).
- **Hardware.** Connect over USB at 115200 baud, read WLED's state and info,
  compare LED counts, and push presets plus the playlist one JSON line at a time
  with flash-write pauses. Live mode streams the preview to the real LEDs as
  tpm2 frames (switching WLED to 921600 baud for big signs and back after).
  Downloads: `presets.json`, `cfg.json` (LED outputs, buttons, relay) and
  `ledmap1.json`.
- Projects autosave in the browser and save/load as `.wledsign.json`. Custom
  `.stl`/`.glb` letters can be imported and fitted with LEDs in the browser.

## Repository layout

```
web/                    Vite + React 19 + TypeScript app (deployed to Pages)
  public/assets/letters letter .glb models, previews, letters-manifest.json
  src/sign              layout, curves, channel wiring, global pixel map
  src/three             React Three Fiber viewport (instanced LEDs, bloom)
  src/sim               software WLED effects and show playback
  src/studio            segment editor, timeline, macro generators
  src/hardware          WLED JSON compiler, Web Serial, tpm2, command queue
tools/extract_letters/  Python pipeline: STL + PNG wiring maps -> manifest + GLBs
.github/workflows/      build, test and deploy to GitHub Pages on push to main
```

## Develop

```sh
cd web
npm ci
npm run dev        # http://localhost:5173
npm test           # unit tests (WLED JSON, tpm2, serial mocks, layout, engine)
npm run build      # type-check + production build into web/dist
```

Regenerating the letter assets is covered in
[tools/extract_letters/README.md](tools/extract_letters/README.md).

## Notes on WLED

- LED outputs (GPIO pins and lengths) live in WLED's config, which its serial
  JSON API can't change. When the counts differ, the Hardware setup dialog lists
  the exact numbers to enter under Config → LED Preferences, or you can POST the
  downloaded `cfg.json` to `/json/cfg` over Wi-Fi.
- Spatial sweep steps need `ledmap1.json` uploaded once on WLED's `/edit` page.
- The preview emulates common effects (Solid, Blink, Breathe, Wipe, Sweep,
  Colorloop, Rainbow, Fade, Theater, Running, Twinkle, Sparkle, Strobe, Chase,
  Fire Flicker). Other effect IDs are pushed unchanged but preview as solid.
