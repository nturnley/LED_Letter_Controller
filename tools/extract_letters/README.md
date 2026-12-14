# Letter asset extractor

Turns the letter folders (`Letter_<X>_16in_25mm_<N>LED/`) into what the web app
loads: one `.glb` per letter, a preview PNG, and `letters-manifest.json` with
every LED's 3D position in physical wiring order.

## Run

```sh
cd tools/extract_letters
uv run extract.py "/mnt/d/3d Prints/Letters/16_inch"      # with uv
# or
python3 -m venv .venv && .venv/bin/pip install -e . && .venv/bin/python extract.py "<folder>"
```

Options: `--only A,B` (re-run some letters and merge into the existing
manifest), `--out` (default `web/public/assets/letters`), `--debug` (default
`debug_overlays/`). It exits non-zero if any letter fails a check.

## How it works

1. **Geometry.** Uses the full unsplit reference STL
   (`3_full_unsplit_reference_25mm/`). Each split print part
   (`1_split_stls_*`) is placed onto it by matching hole centres (ties broken
   by outline overlap) and the rebuilt outline must overlap the full one
   (IoU > 0.95). Joint collars, splints, brackets and test strips are ignored.
2. **Holes (method 1).** Slices the 1.80 mm base plate at Z = 0.9 mm and keeps
   closed loops 11–13 mm across. Larger loops are the letter's counters.
3. **Map PNG (method 2).** Finds the LED markers in the right-hand wiring panel
   of `*_map.png`, fits the pixel→mm transform to the method 1 holes (RMS is
   reported), and checks the counts agree. Markers covered by the legend are
   placed from the STL.
4. **Wiring order.** Follows the wire drawn between markers, starting from the
   end opposite the blue end marker. Links hidden under marker halos are filled
   by joining the nearest fragment ends; the table reports how many. The
   resulting hop lengths must match the range stated in the letter's README.
5. **Z.** Raycasts down onto the base web beside each hole (Z = 1.8 mm).
6. **Output.** Letters are centred on X/Y with Z = 0 at the rear face and +Z
   toward the viewer. `contourGroup` is `inner` for LEDs closer to a counter
   than to the outer edge. `debug_overlays/<X>_verified.png` shows the extracted
   path (localIndex 0..N-1, so source map `#k` = index `k-1`) beside the
   source map for a visual check.
