import { useCallback, useEffect, useMemo, useState } from "react";
import { collection, getDocs, limit, query } from "firebase/firestore";
import { db } from "../../../firebase";
import { Badge, DataTable, EmptyState, PageHeader, Panel, Tabs, dateTime, timeAgo, toDate, type Column } from "../../../components/admin/ui";
import { RiderSheet } from "./riders/RiderSheet";
import { STATUS, type RiderRow } from "./riders/status";

type View = "submitted" | "needs_resubmission" | "approved" | "suspended" | "rejected" | "draft" | "all";

const LABEL: Record<View, string> = {
  submitted: "To review",
  needs_resubmission: "Asked to resubmit",
  approved: "Approved",
  suspended: "Suspended",
  rejected: "Rejected",
  draft: "Signing up",
  all: "All",
};
const ORDER: View[] = ["submitted", "needs_resubmission", "approved", "suspended", "rejected", "draft", "all"];

const viewOf = (r: RiderRow): View => (r.isSuspended ? "suspended" : ((r.verificationStatus as View) || "draft"));
const submittedMs = (r: RiderRow) => toDate(r.submittedAt)?.getTime() ?? toDate(r.createdAt)?.getTime() ?? 0;

export default function RidersSection() {
  const [riders, setRiders] = useState<RiderRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<View | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  const load = useCallback(() => {
    getDocs(query(collection(db, "riders"), limit(500)))
      .then((s) => setRiders(s.docs.map((d) => ({ uid: d.id, ...(d.data() as Omit<RiderRow, "uid">) }))))
      .catch((e) => console.warn("[admin] riders failed:", e))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const counts = useMemo(() => {
    const c: Record<View, number> = { submitted: 0, needs_resubmission: 0, approved: 0, suspended: 0, rejected: 0, draft: 0, all: riders.length };
    for (const r of riders) c[viewOf(r)] = (c[viewOf(r)] || 0) + 1;
    return c;
  }, [riders]);

  // Open on the review queue when there's work in it, otherwise show everyone.
  const active: View = view ?? (counts.submitted > 0 ? "submitted" : "all");
  const list = useMemo(() => {
    const rows = active === "all" ? riders : riders.filter((r) => viewOf(r) === active);
    // The queue is first-in first-out; everything else, newest first.
    return [...rows].sort((a, b) => (active === "submitted" ? submittedMs(a) - submittedMs(b) : submittedMs(b) - submittedMs(a)));
  }, [riders, active]);
  const row = selected ? riders.find((r) => r.uid === selected) : undefined;

  const columns: Column<RiderRow>[] = [
    { key: "name", header: "Rider", cell: (r) => <span className="text-content">{r.fullName || "—"}</span>, sortValue: (r) => String(r.fullName || "").toLowerCase() },
    { key: "phone", header: "Phone", cell: (r) => <span className="font-mono text-[13px]">{r.phoneNumber || "—"}</span>, hideOnMobile: true },
    { key: "vehicle", header: "Vehicle", cell: (r) => r.vehicleType || "—", hideOnMobile: true },
    {
      key: "status",
      header: "Status",
      cell: (r) => {
        const st = STATUS[String(r.verificationStatus)];
        return (
          <span className="inline-flex items-center gap-1.5">
            <Badge tone={st?.tone || "neutral"}>{st?.label || r.verificationStatus || "—"}</Badge>
            {r.isSuspended && <Badge tone="danger">Suspended</Badge>}
          </span>
        );
      },
      sortValue: (r) => String(r.verificationStatus || ""),
    },
    {
      key: "when",
      header: active === "submitted" ? "Waiting" : "Submitted / joined",
      cell: (r) => (r.submittedAt ? (active === "submitted" ? timeAgo(r.submittedAt) : dateTime(r.submittedAt)) : dateTime(r.createdAt)),
      sortValue: submittedMs,
    },
  ];

  return (
    <>
      <PageHeader title="Riders" description="Review applications: check their documents, approve, ask for changes, reject or suspend. Create a rider from Accounts." />
      <div className="mb-3">
        <Tabs value={active} onChange={setView} items={ORDER.map((k) => ({ key: k, label: LABEL[k], count: counts[k] }))} />
      </div>
      <Panel>
        <DataTable
          rows={list}
          columns={columns}
          rowKey={(r) => r.uid}
          loading={loading}
          onRowClick={(r) => setSelected(r.uid)}
          empty={<EmptyState title={active === "submitted" ? "Nothing waiting for review" : "No riders here"} description={active === "submitted" ? "New applications will appear here as riders submit them." : undefined} />}
        />
      </Panel>
      {row && <RiderSheet key={row.uid} rider={row} onClose={() => setSelected(null)} onChanged={load} />}
    </>
  );
}
