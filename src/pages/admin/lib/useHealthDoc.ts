import { useEffect, useState } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { db } from "../../../firebase";

export interface HealthDoc {
  sweepAt?: unknown;
  sweepCounts?: Record<string, number>;
  rollupAt?: unknown;
  rollupDay?: string;
  rollupOrders?: number;
  balanceAt?: unknown;
  smsBalance?: number | null;
  smsBalanceRaw?: string;
  smsBalanceError?: string | null;
  lastError?: { tag: string; at: unknown };
}

/** system_health/worker, live. */
export function useHealthDoc() {
  const [health, setHealth] = useState<HealthDoc | null>(null);
  useEffect(() => onSnapshot(doc(db, "system_health", "worker"), (s) => setHealth((s.data() as HealthDoc) || {})), []);
  return health;
}
