import { useCallback, useEffect, useMemo, useState } from "react";
import { collection, getDocs, limit, orderBy, query, startAfter, type QueryDocumentSnapshot } from "firebase/firestore";
import { db } from "../../../firebase";
import { Badge, Button, DataTable, DetailList, Input, PageHeader, Panel, Select, Sheet, dateTime, notify, type Column } from "../../../components/admin/ui";

interface AuditRow {
  id: string;
  uid?: string | null;
  email?: string | null;
  action?: string;
  target?: string;
  details?: Record<string, unknown>;
  at?: unknown;
}

const PAGE = 200;
const label = (a?: string) => String(a || "").replace(/_/g, " ");

/** Renders any details value compactly: scalars inline, objects as indented JSON. */
function Details({ value }: { value: Record<string, unknown> | undefined }) {
  if (!value || Object.keys(value).length === 0) return <p className="text-sm text-content-muted">No extra details were recorded.</p>;
  return <pre className="max-h-96 overflow-auto rounded-lg border border-edge-2 bg-surface-2 p-3 text-xs text-content-secondary">{JSON.stringify(value, null, 2)}</pre>;
}

/** A change is { before, after }: show only the keys that differ. */
function Changes({ details }: { details: Record<string, unknown> | undefined }) {
  const before = details?.before as Record<string, unknown> | undefined;
  const after = details?.after as Record<string, unknown> | undefined;
  if (!before || !after || typeof before !== "object" || typeof after !== "object") return null;
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  if (keys.length === 0) return null;
  return (
    <div className="mb-4">
      <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-content-muted">Changed</p>
      <DetailList items={keys.map((k) => ({ label: k, value: <span><span className="text-content-muted line-through">{String(before[k] ?? "—")}</span> → {String(after[k] ?? "—")}</span> }))} />
    </div>
  );
}

export default function AuditSection() {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [cursor, setCursor] = useState<QueryDocumentSnapshot | null>(null);
  const [more, setMore] = useState(true);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [action, setAction] = useState("");
  const [open, setOpen] = useState<AuditRow | null>(null);

  const load = useCallback(async (after: QueryDocumentSnapshot | null) => {
    setLoading(true);
    try {
      const q = after ? query(collection(db, "admin_audit"), orderBy("at", "desc"), startAfter(after), limit(PAGE)) : query(collection(db, "admin_audit"), orderBy("at", "desc"), limit(PAGE));
      const snap = await getDocs(q);
      const next = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AuditRow, "id">) }));
      setRows((prev) => (after ? [...prev, ...next] : next));
      setCursor(snap.docs[snap.docs.length - 1] ?? after);
      setMore(snap.docs.length === PAGE);
    } catch (e) {
      notify.error("Couldn't load the audit log", e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(null);
  }, [load]);

  const actions = useMemo(() => [...new Set(rows.map((r) => r.action).filter(Boolean) as string[])].sort(), [rows]);
  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return rows.filter((r) => (!action || r.action === action) && (!needle || `${r.email} ${r.uid} ${r.target} ${r.action}`.toLowerCase().includes(needle)));
  }, [rows, search, action]);

  const columns: Column<AuditRow>[] = [
    { key: "at", header: "When", cell: (r) => dateTime(r.at) },
    { key: "who", header: "Who", cell: (r) => r.email || r.uid || "—", hideOnMobile: true },
    { key: "what", header: "Action", cell: (r) => <Badge tone="neutral">{label(r.action)}</Badge> },
    { key: "target", header: "Target", cell: (r) => <span className="font-mono text-xs">{r.target}</span>, hideOnMobile: true },
  ];

  return (
    <>
      <PageHeader title="Audit log" description="Every change made from the console through the Worker: who, what, when, and the before and after." />
      <Panel>
        <div className="flex flex-wrap items-center gap-2 border-b border-edge-2 p-3">
          <Input className="max-w-xs" placeholder="Search who, target or action" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search the audit log" />
          <Select className="max-w-[14rem]" value={action} onChange={(e) => setAction(e.target.value)} aria-label="Filter by action">
            <option value="">All actions</option>
            {actions.map((a) => (
              <option key={a} value={a}>
                {label(a)}
              </option>
            ))}
          </Select>
          <span className="ml-auto text-xs text-content-muted">
            {shown.length} of {rows.length} loaded
          </span>
        </div>
        <DataTable rows={shown} rowKey={(r) => r.id} columns={columns} loading={loading && rows.length === 0} pageSize={25} onRowClick={setOpen} empty="No audit entries match." />
        {more && (
          <div className="border-t border-edge-2 p-3 text-center">
            <Button size="sm" disabled={loading} onClick={() => load(cursor)}>
              {loading ? "Loading…" : "Load older entries"}
            </Button>
          </div>
        )}
      </Panel>
      {open && (
        <Sheet open onOpenChange={(o) => !o && setOpen(null)} title={label(open.action)} description={dateTime(open.at)}>
          <DetailList
            items={[
              { label: "Who", value: open.email || "—" },
              { label: "Admin uid", value: <span className="font-mono text-xs">{open.uid || "—"}</span> },
              { label: "Target", value: <span className="font-mono text-xs">{open.target}</span> },
            ]}
          />
          <div className="mt-4">
            <Changes details={open.details} />
            <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-content-muted">Details</p>
            <Details value={open.details} />
          </div>
        </Sheet>
      )}
    </>
  );
}
