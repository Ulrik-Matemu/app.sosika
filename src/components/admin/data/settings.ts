/** system_settings/global order-flow settings, live (mirrors workers/src/lib/orderSettings.ts). */
import { useEffect, useState } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { db } from "../../../firebase";

export interface OrderFlowSettings {
  loaded: boolean;
  linksEnabled: boolean;
  timeouts: { remindMin: number; alertOpsMin: number; expireMin: number };
  smsBalanceMin: number;
}

export const DEFAULT_TIMEOUTS = { remindMin: 3, alertOpsMin: 6, expireMin: 10 };

export function useOrderFlowSettings(): OrderFlowSettings {
  const [s, setS] = useState<OrderFlowSettings>({ loaded: false, linksEnabled: false, timeouts: DEFAULT_TIMEOUTS, smsBalanceMin: 200 });
  useEffect(
    () =>
      onSnapshot(doc(db, "system_settings", "global"), (snap) => {
        const d = snap.data() || {};
        const t = d.orderTimeouts || {};
        const ok = (v: unknown) => typeof v === "number" && v > 0;
        const timeouts =
          ok(t.remindMin) && ok(t.alertOpsMin) && ok(t.expireMin) && t.remindMin < t.alertOpsMin && t.alertOpsMin < t.expireMin
            ? { remindMin: t.remindMin, alertOpsMin: t.alertOpsMin, expireMin: t.expireMin }
            : DEFAULT_TIMEOUTS;
        setS({ loaded: true, linksEnabled: d.vendorLinks?.enabled === true, timeouts, smsBalanceMin: Number(d.alerts?.smsBalanceMin) || 200 });
      }),
    []
  );
  return s;
}
