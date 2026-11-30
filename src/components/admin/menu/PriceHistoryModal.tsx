

import {
  X,
  History
} from "lucide-react";

import type { MenuItemWithHistory } from "../MenuItemManager";

/** Every recorded price change for one item. */
export function PriceHistoryModal({ item, onClose }: { item: MenuItemWithHistory; onClose: () => void }) {
  return (
        <div className="fixed inset-0 z-50 bg-scrim backdrop-blur-md flex items-center justify-center p-4">
          <div className="bg-elevated border border-edge-3 w-full max-w-md rounded-xl p-6 space-y-4 ">
            <div className="flex items-center justify-between pb-3 border-b border-edge-2">
              <div>
                <h3 className="font-semibold text-sm text-content flex items-center gap-2">
                  <History size={16} className="text-accent-ink" />
                  <span>Price Change Audit Trail</span>
                </h3>
                <p className="text-xs text-content-tertiary mt-0.5">{item.name}</p>
              </div>
              <button
                onClick={() => onClose()}
                className="text-content-muted hover:text-content"
              >
                <X size={18} />
              </button>
            </div>

            <div className="max-h-72 overflow-y-auto space-y-2.5 text-xs">
              {item.price_history && item.price_history.length > 0 ? (
                item.price_history.map((log, index) => {
                  const dateStr = log.changed_at ? new Date(log.changed_at).toLocaleString() : "Unknown date";
                  const diff = log.new_price - log.old_price;

                  return (
                    <div
                      key={index}
                      className="bg-surface-1 border border-edge-2 p-3 rounded-xl space-y-1.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-mono text-content-muted uppercase">
                          {log.change_type}
                        </span>
                        <span className="text-[11px] text-content-tertiary font-mono">{dateStr}</span>
                      </div>

                      <div className="flex items-center justify-between font-mono">
                        <span className="text-content-tertiary">{log.old_price.toLocaleString()} TZS</span>
                        <span className="text-content-faint">→</span>
                        <span className="text-emerald-ink font-semibold">{log.new_price.toLocaleString()} TZS</span>
                        <span
                          className={`text-[11px] px-2 py-0.5 rounded-full font-bold ${
                            diff >= 0
                              ? "bg-emerald-500/10 text-emerald-ink"
                              : "bg-red-500/10 text-danger-ink"
                          }`}
                        >
                          {diff >= 0 ? `+${diff.toLocaleString()}` : diff.toLocaleString()} TZS
                        </span>
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="text-center text-content-muted py-6">No historical price changes recorded yet.</div>
              )}
            </div>

            <div className="pt-2 text-right">
              <button
                onClick={() => onClose()}
                className="px-4 py-2 rounded-lg bg-surface-2 border border-edge-2 text-xs text-content-secondary hover:text-content"
              >
                Close
              </button>
            </div>
          </div>
        </div>
  );
}
