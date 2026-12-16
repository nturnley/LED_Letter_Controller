import { Cable, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { PushShowButton } from '../studio/PushShowButton';
import { useStudio } from '../state/store';
import type { SignModel } from '../state/useSignModel';
import type { LetterOverride } from '../types';
import { Button, Section } from './controls';
import { RemapPanel } from './RemapPanel';

/**
 * Re-wire flow: press Re-wire, click a letter in the 3D preview, fix its wiring, press Save.
 * Save stores the change in the project and pushes it to the controller. Cancel puts the letter back as it was.
 */
export function RewireSection({ model }: { model: SignModel }) {
  const [active, setActive] = useState(false);
  const selectedId = useStudio((s) => s.selectedLetterId);
  const selectLetter = useStudio((s) => s.selectLetter);
  const update = useStudio((s) => s.update);
  const overrides = useStudio((s) => s.project.overrides);
  const letter = active && selectedId ? model.layout.letters.find((l) => l.id === selectedId) : undefined;
  // What the letter looked like when you picked it, so Cancel can put it back.
  const before = useRef<{ id: string; override: LetterOverride | undefined } | null>(null);
  const [done, setDone] = useState<string>('');

  useEffect(() => {
    if (active && selectedId && before.current?.id !== selectedId) {
      const o = useStudio.getState().project.overrides[selectedId];
      before.current = { id: selectedId, override: o ? (JSON.parse(JSON.stringify(o)) as LetterOverride) : undefined };
      setDone('');
    }
    if (!active || !selectedId) before.current = null;
  }, [active, selectedId]);

  const restore = () => {
    const b = before.current;
    if (!b) return;
    update((p) => {
      const next = { ...p.overrides };
      if (b.override) next[b.id] = b.override;
      else delete next[b.id];
      return { ...p, overrides: next };
    });
  };

  const start = () => {
    selectLetter(null);
    setDone('');
    setActive(true);
  };
  const stop = () => {
    setActive(false);
    selectLetter(null);
    before.current = null;
  };

  return (
    <Section title="Re-wire a letter">
      {!active ? (
        <>
          <p className="text-[11px] text-zinc-400">Tell the app how a letter is really wired (which LED is first and last, extra LEDs, a different order), then save it to the controller.</p>
          <Button variant="primary" onClick={start} testId="rewire-start">
            <Cable size={13} /> Re-wire
          </Button>
          {done && <p className="rounded bg-emerald-950/60 px-2 py-1 text-[11px] text-emerald-200" data-testid="rewire-done">{done}</p>}
        </>
      ) : !letter ? (
        <>
          <p className="rounded bg-sky-950/60 px-2 py-1 text-[12px] text-sky-200" data-testid="rewire-pick">Click the letter you want to re-wire in the 3D preview.</p>
          <Button onClick={stop}>
            <X size={13} /> Cancel
          </Button>
        </>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] text-zinc-200">
              Re-wiring letter <b className="font-mono text-sky-300">{letter.char}</b>
            </span>
            <div className="flex gap-1">
              <Button onClick={() => selectLetter(null)} title="Pick a different letter (keeps the changes made so far)">
                Pick another
              </Button>
              <Button
                onClick={() => {
                  restore();
                  stop();
                }}
                title="Undo this letter's changes and leave"
              >
                <X size={13} /> Cancel
              </Button>
            </div>
          </div>
          <RemapPanel letter={letter} override={overrides[letter.id]} />
          <PushShowButton
            model={model}
            variant="rewire"
            onDone={(ok) => {
              if (ok) {
                setDone(`Saved letter ${letter.char} and pushed it to the controller.`);
                stop();
              }
            }}
          />
        </>
      )}
    </Section>
  );
}
