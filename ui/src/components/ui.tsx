import { useEffect } from "react";
import type { CSSProperties, ReactNode } from "react";
import { explainError } from "../types";

export function ToggleSwitch({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`toggle-switch ${checked ? "is-on" : ""}`}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="toggle-knob" aria-hidden="true" />
    </button>
  );
}

export function RangeSlider({
  label, value, onChange, disabled, min = 0, max = 100, step = 1, format, ariaLabel,
}: {
  label: string; value: number; onChange: (v: number) => void; disabled?: boolean;
  min?: number; max?: number; step?: number; format?: (v: number) => string; ariaLabel?: string;
}) {
  const pct = max === min ? 0 : Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100));
  return (
    <label className="range-slider">
      <span className="range-slider-label">{label}</span>
      <input
        type="range" min={min} max={max} step={step} value={value} disabled={disabled}
        aria-label={ariaLabel ?? label}
        style={{ "--pct": `${pct}%` } as CSSProperties}
        onChange={(e) => onChange(Number(e.currentTarget.value))}
      />
      <strong className="range-badge">{format ? format(value) : `${value}%`}</strong>
    </label>
  );
}

export function SegmentedControl<T extends string>({
  label, options, value, disabled, onChange,
}: {
  label: string;
  options: Array<{ value: T; label: string }>;
  value: T;
  disabled?: boolean;
  onChange: (v: T) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((opt) => (
        <button
          key={opt.value} type="button" disabled={disabled}
          aria-pressed={value === opt.value}
          className={`segmented-btn ${value === opt.value ? "active" : ""}`}
          onClick={() => onChange(opt.value)}
        >{opt.label}</button>
      ))}
    </div>
  );
}

export function ModalSheet({
  open, busy, titleId, eyebrow, children, onClose,
}: {
  open: boolean; busy?: boolean; titleId: string; eyebrow?: string; children: ReactNode; onClose: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);
  if (!open) return null;
  return (
    <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <section className="modal-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        {children}
      </section>
    </div>
  );
}

export function Disclosure({ title = "How this works", children }: { title?: string; children: ReactNode }) {
  return (
    <details className="disclosure">
      <summary>{title}</summary>
      <div className="disclosure-body">{children}</div>
    </details>
  );
}

export function ErrorPanel({ message }: { message: string }) {
  const explanation = explainError(message);
  return (
    <div className="error-panel" role="alert">
      <strong>{explanation.title}</strong>
      <p>{explanation.what}</p>
      <ol className="error-fixes">
        {explanation.fixes.map((fix) => <li key={fix}>{fix}</li>)}
      </ol>
      <details className="disclosure technical"><summary>Technical details</summary><div className="disclosure-body"><p>{message}</p></div></details>
    </div>
  );
}
