import type { ReactNode } from 'react';
import type { Vec3 } from '../types';

export function Section({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="border-b border-zinc-800 px-3 py-3">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">{title}</h3>
        {right}
      </div>
      <div className="space-y-2">{children}</div>
    </section>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="flex items-center justify-between gap-2 text-xs text-zinc-300" title={hint}>
      <span className="shrink-0">{label}</span>
      {children}
    </label>
  );
}

export function NumberInput({
  value,
  onChange,
  min,
  max,
  step = 1,
  width = 'w-20',
  suffix,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  width?: string;
  suffix?: string;
}) {
  return (
    <span className="flex items-center gap-1">
      <input
        type="number"
        className={`${width} rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-right text-xs text-zinc-100 focus:border-sky-500 focus:outline-none`}
        value={Number.isFinite(value) ? value : 0}
        min={min}
        max={max}
        step={step}
        onChange={(e) => {
          const v = e.target.valueAsNumber;
          if (Number.isFinite(v)) onChange(clamp(v, min, max));
        }}
      />
      {suffix && <span className="text-[10px] text-zinc-500">{suffix}</span>}
    </span>
  );
}

export function Slider({ value, onChange, min = 0, max = 255 }: { value: number; onChange: (v: number) => void; min?: number; max?: number }) {
  return (
    <span className="flex items-center gap-2">
      <input type="range" className="w-28 accent-sky-500" min={min} max={max} value={value} onChange={(e) => onChange(e.target.valueAsNumber)} />
      <span className="w-7 text-right text-[10px] tabular-nums text-zinc-400">{value}</span>
    </span>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-2 text-xs text-zinc-300">
      <span>{label}</span>
      <input type="checkbox" className="h-3.5 w-3.5 accent-sky-500" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export function Select<T extends string | number>({
  value,
  onChange,
  options,
  width = 'w-36',
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  width?: string;
}) {
  return (
    <select
      className={`${width} rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none`}
      value={String(value)}
      onChange={(e) => {
        const opt = options.find((o) => String(o.value) === e.target.value);
        if (opt) onChange(opt.value);
      }}
    >
      {options.map((o) => (
        <option key={String(o.value)} value={String(o.value)}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Button({
  children,
  onClick,
  variant = 'default',
  disabled,
  title,
  className = '',
  testId,
}: {
  children: ReactNode;
  testId?: string;
  onClick?: () => void;
  variant?: 'default' | 'primary' | 'danger' | 'ghost';
  disabled?: boolean;
  title?: string;
  className?: string;
}) {
  const styles = {
    default: 'border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-zinc-100',
    primary: 'bg-sky-600 hover:bg-sky-500 text-white',
    danger: 'border border-rose-800 bg-rose-950 hover:bg-rose-900 text-rose-100',
    ghost: 'hover:bg-zinc-800 text-zinc-300',
  }[variant];
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      data-testid={testId}
      onClick={onClick}
      className={`inline-flex items-center justify-center gap-1.5 rounded px-2 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${styles} ${className}`}
    >
      {children}
    </button>
  );
}

export function toHex(c: Vec3): string {
  return `#${c.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('')}`;
}

export function fromHex(h: string): Vec3 {
  const n = parseInt(h.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function ColorInput({ value, onChange, title }: { value: Vec3; onChange: (c: Vec3) => void; title?: string }) {
  return (
    <input
      type="color"
      title={title}
      className="h-6 w-8 cursor-pointer rounded border border-zinc-700 bg-transparent"
      value={toHex(value)}
      onChange={(e) => onChange(fromHex(e.target.value))}
    />
  );
}

export function clamp(v: number, min?: number, max?: number): number {
  let out = v;
  if (min !== undefined) out = Math.max(min, out);
  if (max !== undefined) out = Math.min(max, out);
  return out;
}

export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadJson(obj: unknown, name: string): void {
  downloadBlob(new Blob([JSON.stringify(obj, null, 1)], { type: 'application/json' }), name);
}
