import { useEffect, useState } from "react";
import { adminStatus, type AdminStatus } from "../../../services/workerApi";

/** Which integrations the Worker has configured (no secrets), fetched once per page. */
export function useAdminStatus() {
  const [status, setStatus] = useState<AdminStatus | null>(null);
  useEffect(() => {
    adminStatus()
      .then(setStatus)
      .catch((e) => console.warn("[admin] status failed:", e));
  }, []);
  return status;
}

/** Same, plus whether the Worker couldn't be reached (so the page can say "unknown"). */
export function useAdminStatusState() {
  const [state, setState] = useState<{ status: AdminStatus | null; error: string | null }>({ status: null, error: null });
  useEffect(() => {
    adminStatus()
      .then((status) => setState({ status, error: null }))
      .catch((e) => setState({ status: null, error: e instanceof Error ? e.message : String(e) }));
  }, []);
  return state;
}
