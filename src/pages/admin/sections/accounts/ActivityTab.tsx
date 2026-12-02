import { useEffect, useState } from "react";
import { Boxes, MessageSquare, MousePointerClick, ScrollText, ShieldCheck, Wallet, Workflow } from "lucide-react";
import { DetailList, dateTime, timeAgo } from "../../../../components/admin/ui";
import { adminAccountActivity, type TimelineEvent } from "../../../../services/workerApi";
import type { AccountRow } from "./useAccounts";

const ICON = { order: Boxes, status: Workflow, sms: MessageSquare, link: MousePointerClick, audit: ShieldCheck, review: ScrollText, wallet: Wallet } as const;

type Result = Awaited<ReturnType<typeof adminAccountActivity>>;

export function ActivityTab({ row }: { row: AccountRow }) {
  const [data, setData] = useState<Result | undefined>();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    adminAccountActivity(row.type, row.uid)
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [row.type, row.uid]);

  if (error) return <p className="text-sm text-danger-ink">Couldn't load the activity: {error}</p>;
  if (!data) return <p className="text-sm text-content-muted">Loading…</p>;

  const when = (iso: string | null) => (iso ? `${timeAgo(iso)} (${dateTime(iso)})` : "—");
  return (
    <div className="space-y-5">
      <DetailList
        items={[
          { label: "App open (last token refresh)", value: when(data.seen.activeAt) },
          { label: "Last request to Sosika", value: data.seen.presenceAt ? `${when(data.seen.presenceAt)}${data.lastPath ? ` · ${data.lastPath}` : ""}` : "—" },
          { label: "Last sign-in", value: when(data.seen.signInAt) },
        ]}
      />
      <p className="text-xs text-content-muted">Customers who check out as guests don't have a sign-in, so for them orders are the best sign of life.</p>

      <section>
        <h4 className="mb-2 text-xs font-medium text-content-muted">Recent activity</h4>
        {data.events.length === 0 && <p className="text-sm text-content-muted">Nothing recorded yet.</p>}
        <ol className="space-y-1.5">
          {data.events.map((e: TimelineEvent, i) => {
            const Icon = ICON[e.kind];
            return (
              <li key={`${e.at}-${i}`} className="flex items-start gap-2.5 rounded-lg border border-edge-2 px-3 py-2">
                <Icon className="mt-0.5 h-4 w-4 shrink-0 text-content-muted" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-content">{e.title}</p>
                  {e.detail && <p className="text-xs text-content-muted">{e.detail}</p>}
                </div>
                <span className="shrink-0 text-xs text-content-muted" title={dateTime(e.at)}>{timeAgo(e.at)}</span>
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}
