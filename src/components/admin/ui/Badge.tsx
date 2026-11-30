import type { ReactNode } from "react";
import { cn } from "../../../lib/utils";

export type Tone = "neutral" | "accent" | "success" | "warning" | "danger" | "violet";

export const TONE_CLASSES: Record<Tone, string> = {
  neutral: "bg-surface-2 text-content-secondary border-edge-2",
  accent: "bg-sosika-cyan/10 text-accent-ink border-sosika-cyan/25",
  success: "bg-emerald-500/10 text-emerald-ink border-emerald-500/25",
  warning: "bg-amber-500/10 text-amber-ink border-amber-500/25",
  danger: "bg-red-500/10 text-danger-ink border-red-500/25",
  violet: "bg-violet-500/10 text-violet-ink border-violet-500/25",
};

export const TONE_TEXT: Record<Tone, string> = {
  neutral: "text-content-tertiary",
  accent: "text-accent-ink",
  success: "text-emerald-ink",
  warning: "text-amber-ink",
  danger: "text-danger-ink",
  violet: "text-violet-ink",
};

export function Badge({ tone = "neutral", children, className, dot }: { tone?: Tone; children: ReactNode; className?: string; dot?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-4 whitespace-nowrap", TONE_CLASSES[tone], className)}>
      {dot && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}
