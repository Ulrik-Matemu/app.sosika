import { useEffect, useState } from "react";
import { adminLastSeen, type SeenInfo } from "../../../../services/workerApi";

/** Last-seen info for a list of accounts, fetched in one call (the Worker blends sign-in, token refresh and request times). */
export function useLastSeen(uids: string[]) {
  const [seen, setSeen] = useState<Record<string, SeenInfo>>({});
  const [loading, setLoading] = useState(false);
  const key = uids.join(",");
  useEffect(() => {
    if (uids.length === 0) return;
    let live = true;
    setLoading(true);
    adminLastSeen(uids.slice(0, 300))
      .then((r) => live && setSeen((prev) => ({ ...prev, ...r.seen })))
      .catch((e) => console.warn("[admin] last seen failed:", e))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return { seen, loading };
}

