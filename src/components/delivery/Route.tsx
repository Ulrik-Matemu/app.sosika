/**
 * The route line, the mark of this service: a 4px cyan line from a hollow ring
 * (start) to a solid dot (end). Decoration only, so screen readers skip it.
 */
import type { ReactNode } from "react";

export interface Stop {
  key: string;
  content: ReactNode;
  /** No marker and no indent: the line runs into the content, e.g. a full-width button. */
  bare?: boolean;
}

export function Route({ stops, className = "", gap = "pb-5" }: { stops: Stop[]; className?: string; gap?: string }) {
  return (
    <div className={className}>
      {stops.map((stop, i) => {
        const last = i === stops.length - 1;
        return (
          <div key={stop.key} className={`relative ${stop.bare ? "" : "pl-[42px]"} ${last ? "" : gap}`}>
            {!stop.bare && (
              <span aria-hidden data-route={last ? "end" : "stop"} className={`absolute left-0 top-[2px] w-[22px] h-[22px] rounded-full ${last ? "bg-sosika-cyan" : "border-4 border-sosika-cyan"}`} />
            )}
            {!last && <span aria-hidden data-route="line" className={`absolute left-[9px] top-[24px] w-1 bg-sosika-cyan ${stops[i + 1].bare ? "-bottom-6" : "-bottom-[2px]"}`} />}
            {stop.content}
          </div>
        );
      })}
    </div>
  );
}
