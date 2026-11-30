/**
 * Charts for the admin console. Colours come from the --viz-* tokens in
 * src/index.css (dataviz reference palette, separate light and dark steps).
 * Thin marks, quiet grid, hover tooltip on every chart, text in text inks,
 * a legend whenever there's more than one series.
 */
import type { ReactNode } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { cn } from "../../lib/utils";

const AXIS = { fontSize: 11, fill: "var(--viz-axis)" };

export interface SeriesSpec {
  key: string;
  label: string;
  color: string;
}

function TooltipBox({ title, rows }: { title: ReactNode; rows: { label: string; value: string; color?: string }[] }) {
  return (
    <div className="rounded-lg border border-edge-2 bg-elevated px-3 py-2 text-xs shadow-lg">
      <div className="mb-1 font-medium text-content">{title}</div>
      {rows.map((r) => (
        <div key={r.label} className="flex items-center justify-between gap-4 text-content-secondary">
          <span className="flex items-center gap-1.5">
            {r.color && <span className="h-2 w-2 rounded-sm" style={{ background: r.color }} />}
            {r.label}
          </span>
          <span className="tabular-nums text-content">{r.value}</span>
        </div>
      ))}
    </div>
  );
}

export function Legend({ series, className }: { series: SeriesSpec[]; className?: string }) {
  return (
    <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-content-muted", className)}>
      {series.map((s) => (
        <span key={s.key} className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />
          {s.label}
        </span>
      ))}
    </div>
  );
}

/** One measure over time. `kind="bar"` for counts per day, "area" for continuous trends. */
export function TrendChart<T extends Record<string, unknown>>({
  data,
  x,
  y,
  label,
  format = (v) => String(v),
  kind = "area",
  color = "var(--viz-1)",
  height = 200,
}: {
  data: T[];
  x: keyof T & string;
  y: keyof T & string;
  label: string;
  format?: (v: number) => string;
  kind?: "area" | "bar";
  color?: string;
  height?: number;
}) {
  const tooltip = (
    <Tooltip
      cursor={kind === "bar" ? { fill: "var(--viz-grid)" } : { stroke: "var(--viz-axis)", strokeDasharray: "3 3" }}
      content={({ active, payload }) =>
        active && payload?.length ? (
          <TooltipBox title={String(payload[0].payload[x])} rows={[{ label, value: format(Number(payload[0].value) || 0), color }]} />
        ) : null
      }
    />
  );
  const axes = (
    <>
      <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
      <XAxis dataKey={x} tick={AXIS} tickLine={false} axisLine={false} minTickGap={24} />
      <YAxis tick={AXIS} tickLine={false} axisLine={false} width={44} allowDecimals={false} tickFormatter={(v) => format(Number(v))} />
    </>
  );
  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer>
        {kind === "bar" ? (
          <BarChart data={data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
            {axes}
            {tooltip}
            <Bar dataKey={y} fill={color} radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
          </BarChart>
        ) : (
          <AreaChart data={data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
            {axes}
            {tooltip}
            <Area dataKey={y} type="monotone" stroke={color} strokeWidth={2} fill={color} fillOpacity={0.12} isAnimationActive={false} dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--elevated)" }} />
          </AreaChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}

/** Parts of a whole per day (e.g. SMS by outcome). Legend above, 2px gaps between segments. */
export function StackedBars<T extends Record<string, unknown>>({
  data,
  x,
  series,
  height = 220,
  format = (v) => String(v),
}: {
  data: T[];
  x: keyof T & string;
  series: SeriesSpec[];
  height?: number;
  format?: (v: number) => string;
}) {
  return (
    <div>
      <Legend series={series} className="mb-2" />
      <div style={{ height }} className="w-full">
        <ResponsiveContainer>
          <BarChart data={data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
            <XAxis dataKey={x} tick={AXIS} tickLine={false} axisLine={false} minTickGap={24} />
            <YAxis tick={AXIS} tickLine={false} axisLine={false} width={44} allowDecimals={false} />
            <Tooltip
              cursor={{ fill: "var(--viz-grid)" }}
              content={({ active, payload }) =>
                active && payload?.length ? (
                  <TooltipBox
                    title={String(payload[0].payload[x])}
                    rows={series.map((s) => ({ label: s.label, value: format(Number(payload[0].payload[s.key]) || 0), color: s.color }))}
                  />
                ) : null
              }
            />
            {series.map((s, i) => (
              <Bar
                key={s.key}
                dataKey={s.key}
                stackId="a"
                fill={s.color}
                stroke="var(--elevated)"
                strokeWidth={1}
                maxBarSize={28}
                radius={i === series.length - 1 ? [4, 4, 0, 0] : [0, 0, 0, 0]}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/** Ordered stages (each a subset of the one before), with counts and share of the first. */
export function Funnel({ steps }: { steps: { label: string; value: number; hint?: string }[] }) {
  const top = Math.max(1, steps[0]?.value || 0);
  const ramp = ["var(--viz-seq-5)", "var(--viz-seq-4)", "var(--viz-seq-3)", "var(--viz-seq-2)", "var(--viz-seq-2)"];
  return (
    <div className="space-y-2.5">
      {steps.map((s, i) => {
        const share = s.value / top;
        return (
          <div key={s.label} title={`${s.label}: ${s.value} (${Math.round(share * 100)}%)`}>
            <div className="mb-1 flex items-baseline justify-between gap-2 text-xs">
              <span className="text-content-secondary">{s.label}</span>
              <span className="tabular-nums text-content">
                {s.value.toLocaleString("en-US")}
                {i > 0 && <span className="ml-1.5 text-content-muted">{Math.round(share * 100)}%</span>}
              </span>
            </div>
            <div className="h-2.5 overflow-hidden rounded-sm bg-surface-2">
              <div className="h-full rounded-sm" style={{ width: `${Math.max(share * 100, s.value > 0 ? 1.5 : 0)}%`, background: ramp[Math.min(i, ramp.length - 1)] }} />
            </div>
            {s.hint && <p className="mt-0.5 text-[11px] text-content-faint">{s.hint}</p>}
          </div>
        );
      })}
    </div>
  );
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Orders by weekday × hour (EAT). `cells[weekday 0=Mon][hour]`. */
export function Heatmap({ cells }: { cells: number[][] }) {
  const max = Math.max(1, ...cells.flat());
  const step = (v: number) => (v === 0 ? "var(--viz-seq-0)" : `var(--viz-seq-${Math.min(5, Math.max(1, Math.ceil((v / max) * 5)))})`);
  return (
    <div className="overflow-x-auto">
      <div className="inline-grid min-w-full gap-[2px]" style={{ gridTemplateColumns: `32px repeat(24, minmax(14px, 1fr))` }}>
        <span />
        {Array.from({ length: 24 }, (_, h) => (
          <span key={h} className="text-center text-[10px] text-content-faint">
            {h % 3 === 0 ? h : ""}
          </span>
        ))}
        {cells.map((row, d) => (
          <div key={d} className="contents">
            <span className="pr-1 text-right text-[11px] leading-[16px] text-content-muted">{WEEKDAYS[d]}</span>
            {row.map((v, h) => (
              <span
                key={h}
                className="h-4 rounded-[3px]"
                style={{ background: step(v) }}
                title={`${WEEKDAYS[d]} ${String(h).padStart(2, "0")}:00–${String(h).padStart(2, "0")}:59 · ${v} order${v === 1 ? "" : "s"}`}
              />
            ))}
          </div>
        ))}
      </div>
      <div className="mt-2 flex items-center gap-1.5 text-[11px] text-content-faint">
        <span>Fewer</span>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <span key={i} className="h-2.5 w-4 rounded-[2px]" style={{ background: `var(--viz-seq-${i})` }} />
        ))}
        <span>More</span>
      </div>
    </div>
  );
}

/** Ranked rows with a proportional bar (top items, pages, sources). */
export function BarList({ rows, format = (v) => v.toLocaleString("en-US"), empty = "No data yet" }: { rows: { label: ReactNode; value: number; hint?: ReactNode }[]; format?: (v: number) => string; empty?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (rows.length === 0) return <p className="py-6 text-center text-sm text-content-muted">{empty}</p>;
  return (
    <ul className="space-y-1.5">
      {rows.map((r, i) => (
        <li key={i} className="relative overflow-hidden rounded-md px-2.5 py-1.5">
          <span className="absolute inset-y-0 left-0 rounded-md bg-sosika-cyan/10" style={{ width: `${(r.value / max) * 100}%` }} />
          <span className="relative flex items-center justify-between gap-3 text-sm">
            <span className="min-w-0 truncate text-content-secondary">
              {r.label}
              {r.hint && <span className="ml-1.5 text-xs text-content-faint">{r.hint}</span>}
            </span>
            <span className="shrink-0 tabular-nums text-content">{format(r.value)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
