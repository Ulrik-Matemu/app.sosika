import type { ReactNode } from "react";
import { cn } from "../../../lib/utils";

/** Segmented control for switching views inside a section. */
export function Tabs<K extends string>({
  value,
  onChange,
  items,
  className,
}: {
  value: K;
  onChange: (k: K) => void;
  items: { key: K; label: ReactNode; count?: number }[];
  className?: string;
}) {
  return (
    <div role="tablist" className={cn("scrollbar-hide inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-edge-2 bg-surface-1 p-0.5", className)}>
      {items.map((it) => (
        <button
          key={it.key}
          role="tab"
          type="button"
          aria-selected={value === it.key}
          onClick={() => onChange(it.key)}
          className={cn(
            "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-[13px] font-medium transition-colors",
            value === it.key ? "bg-elevated text-content shadow-sm border border-edge-2" : "text-content-muted hover:text-content border border-transparent"
          )}
        >
          {it.label}
          {typeof it.count === "number" && <span className="tabular-nums text-content-faint">{it.count}</span>}
        </button>
      ))}
    </div>
  );
}
