/**
 * The console's one date-range control (replaces three copies of
 * getTimeWindow). Ranges are local-time day boundaries; "all" has no start.
 */
import { useMemo, useState } from "react";
import { cn } from "../../../lib/utils";
import { Input } from "./Field";

export type RangePreset = "today" | "7d" | "30d" | "90d" | "365d" | "all" | "custom";

export interface DateRangeValue {
  preset: RangePreset;
  start: Date | null;
  end: Date;
  label: string;
}

const PRESETS: { key: RangePreset; label: string; days?: number }[] = [
  { key: "today", label: "Today", days: 0 },
  { key: "7d", label: "7D", days: 6 },
  { key: "30d", label: "30D", days: 29 },
  { key: "90d", label: "90D", days: 89 },
  { key: "365d", label: "1Y", days: 364 },
  { key: "all", label: "All" },
  { key: "custom", label: "Custom" },
];

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const endOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function rangeFor(preset: RangePreset, custom?: { from: string; to: string }, now = new Date()): DateRangeValue {
  if (preset === "custom" && custom?.from && custom?.to) {
    const start = startOfDay(new Date(`${custom.from}T00:00:00`));
    const end = endOfDay(new Date(`${custom.to}T00:00:00`));
    return { preset, start, end, label: `${custom.from} → ${custom.to}` };
  }
  const p = PRESETS.find((x) => x.key === preset) || PRESETS[2];
  if (p.key === "all" || p.days === undefined) return { preset: "all", start: null, end: endOfDay(now), label: "All time" };
  const start = startOfDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - p.days));
  return { preset: p.key, start, end: endOfDay(now), label: p.key === "today" ? "Today" : `Last ${p.days + 1} days` };
}

export function useDateRange(initial: RangePreset = "30d") {
  const [preset, setPreset] = useState<RangePreset>(initial);
  const today = isoDay(new Date());
  const [custom, setCustom] = useState({ from: isoDay(new Date(Date.now() - 6 * 86400000)), to: today });
  const range = useMemo(() => rangeFor(preset, custom), [preset, custom]);
  return { range, preset, setPreset, custom, setCustom };
}

export function DateRangePicker({
  preset,
  setPreset,
  custom,
  setCustom,
  presets = ["today", "7d", "30d", "90d", "365d", "all", "custom"],
}: ReturnType<typeof useDateRange> & { presets?: RangePreset[] }) {
  return (
    <div className="flex max-w-full flex-wrap items-center gap-2">
      <div className="scrollbar-hide inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-edge-2 bg-surface-1 p-0.5">
        {PRESETS.filter((p) => presets.includes(p.key)).map((p) => (
          <button
            key={p.key}
            type="button"
            onClick={() => setPreset(p.key)}
            className={cn(
              "shrink-0 rounded-md px-2.5 py-1 text-[13px] font-medium transition-colors border",
              preset === p.key ? "bg-elevated text-content border-edge-2 shadow-sm" : "text-content-muted hover:text-content border-transparent"
            )}
          >
            {p.label}
          </button>
        ))}
      </div>
      {preset === "custom" && (
        <div className="flex items-center gap-1.5">
          <Input type="date" value={custom.from} max={custom.to} onChange={(e) => setCustom({ ...custom, from: e.target.value })} className="h-8 w-[140px] text-xs" />
          <span className="text-content-faint text-xs">to</span>
          <Input type="date" value={custom.to} min={custom.from} onChange={(e) => setCustom({ ...custom, to: e.target.value })} className="h-8 w-[140px] text-xs" />
        </div>
      )}
    </div>
  );
}
