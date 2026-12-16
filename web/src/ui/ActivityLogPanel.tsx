import { useState } from 'react';
import { activityText, clearActivity, logActivity, useActivity } from '../state/activity';

/** The diary of what you did and what the controller did in response. Copy it into a bug report, or let Claude read it. */
export function ActivityLogPanel() {
  const list = useActivity((s) => s.list);
  const [beats, setBeats] = useState(false);
  const [copied, setCopied] = useState(false);
  const shown = list.filter((e) => beats || e.kind !== 'beat').slice(-60);
  return (
    <div className="space-y-1.5" data-testid="activity-log">
      <div className="flex flex-wrap items-center gap-2 text-[11px]">
        <b className="text-zinc-200">Activity log</b>
        <span className="text-zinc-500">{list.length} entries, saved across crashes</span>
        <label className="ml-auto flex items-center gap-1 text-zinc-400">
          <input type="checkbox" checked={beats} onChange={(e) => setBeats(e.target.checked)} aria-label="Show heartbeats" /> heartbeats
        </label>
        <button
          type="button"
          className="rounded border border-zinc-600 px-2 py-0.5 text-zinc-200 hover:bg-zinc-800"
          onClick={() => {
            void navigator.clipboard?.writeText(activityText(list, 500)).then(() => setCopied(true));
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
        <button type="button" className="rounded border border-zinc-600 px-2 py-0.5 text-zinc-200 hover:bg-zinc-800" onClick={() => { clearActivity(); logActivity('note', 'Log cleared by the user'); }}>
          Clear
        </button>
      </div>
      <pre className="max-h-56 overflow-auto rounded bg-black/50 p-2 font-mono text-[10px] leading-snug text-zinc-300" data-testid="activity-lines">
        {activityText(shown, 60) || 'Nothing yet.'}
      </pre>
    </div>
  );
}
