import { Badge, timeAgo } from "../../../../components/admin/ui";

const ONLINE_MS = 15 * 60_000;

/** "Online now", "3 h ago", or "—" when there's no sign of them. */
export function LastSeen({ ms, loading }: { ms: number | null | undefined; loading?: boolean }) {
  if (ms === null || ms === undefined) return <span className="text-content-muted">{loading ? "…" : "Never seen"}</span>;
  if (Date.now() - ms < ONLINE_MS) return <Badge tone="success" dot>Online now</Badge>;
  return <span className="text-content-secondary">{timeAgo(new Date(ms).toISOString())}</span>;
}
