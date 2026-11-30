import type { ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { cn } from "../../../lib/utils";
import { Panel } from "./Panel";

/**
 * One number with its label. `delta` is a fraction (+0.12 = +12%) against
 * `deltaLabel` (e.g. "vs last Mon"); `invert` when lower is better.
 */
export function StatTile({
  label,
  value,
  hint,
  delta,
  deltaLabel,
  invert,
  icon,
  children,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  delta?: number | null;
  deltaLabel?: string;
  invert?: boolean;
  icon?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const hasDelta = typeof delta === "number" && Number.isFinite(delta);
  const good = hasDelta && (invert ? delta! < 0 : delta! > 0);
  const flat = hasDelta && Math.abs(delta!) < 0.005;
  return (
    <Panel className={cn("min-w-0 p-3.5 sm:p-4", className)}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-content-muted">{label}</span>
        {icon && <span className="text-content-faint">{icon}</span>}
      </div>
      <div className="mt-2 text-lg font-semibold tracking-tight text-content tabular-nums sm:text-2xl">{value}</div>
      {(hasDelta || hint) && (
        <div className="mt-1 flex items-center gap-1.5 text-xs">
          {hasDelta && (
            <span className={cn("inline-flex items-center gap-0.5 font-medium tabular-nums", flat ? "text-content-muted" : good ? "text-emerald-ink" : "text-danger-ink")}>
              {!flat && (delta! > 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />)}
              {flat ? "0%" : `${Math.abs(delta! * 100).toFixed(Math.abs(delta!) < 0.1 ? 1 : 0)}%`}
            </span>
          )}
          {hasDelta && deltaLabel && <span className="text-content-faint">{deltaLabel}</span>}
          {!hasDelta && hint && <span className="text-content-muted">{hint}</span>}
        </div>
      )}
      {hasDelta && hint && <div className="mt-1 text-xs text-content-muted">{hint}</div>}
      {children && <div className="mt-3">{children}</div>}
    </Panel>
  );
}

/** (now - before) / before, or null when there's no baseline. */
export function change(now: number, before: number): number | null {
  if (!Number.isFinite(now) || !Number.isFinite(before) || before === 0) return null;
  return (now - before) / before;
}
