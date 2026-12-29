/**
 * The pieces of the item-delivery screens. Sizes are in rem so they grow with
 * the reader's text size; nothing tappable is smaller than 44px (2.75rem).
 */
import { useId, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Link } from "react-router-dom";
import type { Dictionary } from "../../i18n/en";

export function LangButton({ t, onToggle }: { t: Dictionary; onToggle: () => void }) {
  return (
    <button type="button" onClick={onToggle} aria-label={t.common.switchTo} className="min-w-[2.75rem] min-h-[2.75rem] flex-none rounded-full bg-surface-2 border border-edge-2 text-[0.8125rem] font-bold text-content">
      {t.common.switchShort}
    </button>
  );
}

export function Screen({ t, onToggle, back, children }: { t: Dictionary; onToggle: () => void; back?: string; children: ReactNode }) {
  return (
    <div className="min-h-screen bg-ground text-content">
      <main className="max-w-md mx-auto px-6 pt-3 pb-10 flex flex-col min-h-screen">
        <div className="flex items-center justify-between min-h-[2.75rem]">
          {back ? (
            <Link to={back} aria-label={t.common.back} className="-ml-3 w-11 h-11 flex items-center justify-center rounded-full">
              <ArrowLeft className="w-5 h-5" aria-hidden />
            </Link>
          ) : (
            <span className="font-brand font-black text-[1.1875rem] text-accent-ink">Sosika</span>
          )}
          <LangButton t={t} onToggle={onToggle} />
        </div>
        {children}
      </main>
    </div>
  );
}

/** A blank page in the theme colour, for the moment before words or config arrive. */
export const Blank = () => <div className="min-h-screen bg-ground" aria-busy="true" />;

export const Title = ({ children }: { children: ReactNode }) => <h1 className="mt-3 mb-4 text-[1.875rem] leading-[1.1] font-extrabold tracking-tight break-words">{children}</h1>;

export function Field({ label, error, hideLabel, ...input }: { label: string; error?: string; hideLabel?: boolean } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="mt-3">
      <label htmlFor={id} className={hideLabel ? "sr-only" : "block mb-1.5 text-[0.875rem] font-semibold text-content-secondary"}>
        {label}
      </label>
      <input
        id={id}
        aria-invalid={!!error}
        aria-describedby={error ? `${id}-error` : undefined}
        className={`w-full min-h-[3.375rem] px-4 rounded-2xl bg-surface-2 border text-base text-content placeholder:text-content-muted focus:outline-none focus:border-sosika-cyan ${error ? "border-danger-ink" : "border-edge-3"}`}
        {...input}
      />
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-1.5 text-[0.875rem] text-danger-ink">
          {error}
        </p>
      )}
    </div>
  );
}

/** One of a few, shown as pills. The chosen one is filled. */
export function Choice<T extends string | boolean>({ label, value, options, onPick, error, stacked }: { label: string; value: T | null; options: { value: T; label: string; hint?: string }[]; onPick: (v: T) => void; error?: string; stacked?: boolean }) {
  const id = useId();
  return (
    <div className="mt-4">
      <span id={id} className="block mb-2 text-[0.875rem] font-semibold text-content-secondary">
        {label}
      </span>
      <div role="group" aria-labelledby={id} className={stacked ? "grid grid-cols-2 gap-2" : "flex flex-wrap gap-2"}>
        {options.map((o) => (
          <button
            key={String(o.value)}
            type="button"
            aria-pressed={value === o.value}
            onClick={() => onPick(o.value)}
            className={`min-h-[2.75rem] min-w-[4.5rem] px-4 py-2 border text-[0.9375rem] font-bold ${stacked ? "rounded-2xl" : "rounded-full"} ${
              value === o.value ? "bg-content text-ground border-content" : "bg-transparent text-content border-edge-3"
            }`}
          >
            {o.label}
            {o.hint && <span className="block text-[0.75rem] font-medium opacity-80">{o.hint}</span>}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="mt-1.5 text-[0.875rem] text-danger-ink">
          {error}
        </p>
      )}
    </div>
  );
}

export const primaryClass =
  "w-full min-h-[3.75rem] px-4 py-3 flex items-center justify-center text-center rounded-[6px_22px_22px_22px] bg-sosika-cyan text-on-accent text-[1.0625rem] font-extrabold disabled:opacity-60";
export const secondaryClass = "w-full min-h-[3.25rem] px-4 py-2 flex items-center justify-center gap-2 text-center rounded-2xl border border-edge-3 bg-surface-1 text-[0.9375rem] font-bold text-content disabled:opacity-60";

export const Primary = (props: ButtonHTMLAttributes<HTMLButtonElement>) => <button type="button" {...props} className={primaryClass} />;
export const Secondary = (props: ButtonHTMLAttributes<HTMLButtonElement>) => <button type="button" {...props} className={secondaryClass} />;

export function Problem({ children, action, onAction }: { children: ReactNode; action?: string; onAction?: () => void }) {
  return (
    <div role="alert" className="mt-3 rounded-2xl border border-sosika-amber/40 bg-sosika-amber/10 px-4 py-3 text-[0.9375rem]">
      <p>{children}</p>
      {action && (
        <button type="button" onClick={onAction} className="min-h-[2.75rem] mt-1 font-bold underline">
          {action}
        </button>
      )}
    </div>
  );
}
