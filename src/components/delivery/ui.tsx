/**
 * The pieces of the item-delivery screens. Sizes are in rem so they grow with
 * the reader's text size; nothing tappable is smaller than 44px (2.75rem).
 */
import { useEffect, useId, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from "react";
import { ArrowLeft, Check } from "lucide-react";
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
              <ArrowLeft className="w-6 h-6" strokeWidth={2.5} aria-hidden />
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

const TITLE = { 30: "text-[1.875rem]", 35: "text-[2.1875rem]", 40: "text-[2.5rem]", 42: "text-[2.625rem]" };
/** `size` is the pixel size on the design canvas; it still grows with the reader's text size. */
export const Title = ({ children, size = 30, className = "mt-3 mb-4" }: { children: ReactNode; size?: keyof typeof TITLE; className?: string }) => (
  <h1 className={`${TITLE[size]} ${className} leading-[1.1] font-extrabold tracking-tight break-words`}>{children}</h1>
);

type FieldProps = { label: string; error?: string; hideLabel?: boolean; quiet?: boolean; accent?: boolean; multiline?: boolean } & InputHTMLAttributes<HTMLInputElement> &
  TextareaHTMLAttributes<HTMLTextAreaElement>;

/** `quiet` is the small grey label; `accent` the cyan outline of the main search box. */
export function Field({ label, error, hideLabel, quiet, accent, multiline, ...input }: FieldProps) {
  const id = useId();
  const Box = multiline ? "textarea" : "input";
  const edge = error ? "border border-danger-ink" : accent ? "border-2 border-sosika-cyan" : "border border-edge-3";
  return (
    <div className="mt-3">
      <label htmlFor={id} className={hideLabel ? "sr-only" : quiet ? "block mb-2 text-[0.875rem] font-semibold text-content-tertiary" : "block mb-2 text-[0.9375rem] font-bold text-content"}>
        {label}
      </label>
      <Box
        id={id}
        aria-invalid={!!error}
        aria-describedby={error ? `${id}-error` : undefined}
        className={`w-full min-h-[3.375rem] px-4 rounded-2xl bg-surface-2 text-base text-content placeholder:text-content-muted focus:outline-none focus:border-sosika-cyan ${multiline ? "py-3.5 h-[5.75rem] resize-none" : ""} ${edge}`}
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

/** A yes/no style question as one row: the words on the left, the answers on the right. */
export function Question<T extends string | boolean>({ label, value, options, onPick, error }: { label: string; value: T | null; options: { value: T; label: string }[]; onPick: (v: T) => void; error?: string }) {
  const id = useId();
  return (
    <div className="min-h-[4rem] py-2 border-b border-edge-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <span id={id} className="text-[0.9375rem] font-bold">
          {label}
        </span>
        <div role="group" aria-labelledby={id} className="flex gap-2">
          {options.map((o) => (
            <button key={String(o.value)} type="button" aria-pressed={value === o.value} onClick={() => onPick(o.value)} className={`${pill(value === o.value)} min-w-[4.5rem] rounded-full`}>
              {o.label}
            </button>
          ))}
        </div>
      </div>
      {error && (
        <p role="alert" className="mt-1.5 text-[0.875rem] text-danger-ink">
          {error}
        </p>
      )}
    </div>
  );
}

const pill = (on: boolean) => `min-h-[2.75rem] px-3.5 py-2 border text-[0.9375rem] font-bold ${on ? "bg-content text-ground border-content" : "bg-transparent text-content border-edge-3"}`;

/** Said once on each screen while deliveries are not running. */
export const NotLive = ({ children }: { children: ReactNode }) => (
  <p data-notice="not-live" className="my-3 rounded-2xl border border-sosika-amber/40 bg-sosika-amber/10 px-4 py-2.5 text-[0.875rem] font-semibold">
    {children}
  </p>
);

/** Replaces a form once it has been sent. Focus moves to the heading, which reads out the sentence too. */
export function Success({ title, body, children }: { title: string; body: string; children: ReactNode }) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="flex-1 flex flex-col">
      <div className="flex-1 flex flex-col justify-center py-8">
        <span aria-hidden className="w-[4.5rem] h-[4.5rem] mb-6 rounded-full bg-sosika-cyan text-on-accent flex items-center justify-center">
          <Check className="w-9 h-9" strokeWidth={3} />
        </span>
        <h1 ref={heading} tabIndex={-1} aria-describedby={id} className="text-[2.1875rem] leading-[1.1] font-extrabold tracking-tight break-words focus:outline-none">
          {title}
        </h1>
        <p id={id} className="mt-3 text-[1.0625rem] leading-relaxed text-content-secondary break-words">
          {body}
        </p>
      </div>
      {children}
    </div>
  );
}

/** One of a few, shown as pills. The chosen one is filled. */
export function Choice<T extends string | boolean>({ label, value, options, onPick, error, stacked }: { label: string; value: T | null; options: { value: T; label: string; hint?: string }[]; onPick: (v: T) => void; error?: string; stacked?: boolean }) {
  const id = useId();
  return (
    <div className="mt-4">
      <span id={id} className="block mb-2 text-[0.9375rem] font-bold">
        {label}
      </span>
      <div role="group" aria-labelledby={id} className={stacked ? "grid grid-cols-2 gap-2" : "flex flex-wrap gap-2"}>
        {options.map((o) => (
          <button
            key={String(o.value)}
            type="button"
            aria-pressed={value === o.value}
            onClick={() => onPick(o.value)}
            className={`${pill(value === o.value)} min-w-[4.5rem] ${stacked ? `rounded-2xl ${o.hint ? "min-h-[4.25rem]" : "min-h-[3.25rem]"}` : "rounded-full"}`}
          >
            {o.label}
            {o.hint && <span className="block text-[0.8125rem] font-medium opacity-80">{o.hint}</span>}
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
/** The plain cyan text link used under a main action. */
export const linkClass = "min-h-[3rem] flex items-center justify-center gap-2 text-center text-[0.9375rem] font-bold text-accent-ink";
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
