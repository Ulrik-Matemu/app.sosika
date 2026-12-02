import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Plus, Search } from "lucide-react";
import { Badge, Button, DataTable, EmptyState, Input, PageHeader, Panel, Tabs, dateTime, toDate, type Column } from "../../../components/admin/ui";
import type { AccountType } from "../../../services/workerApi";
import { useAdminSession } from "../../../components/my-components/adminSession";
import { can } from "../../../lib/adminRole";
import { AccountSheet } from "./accounts/AccountSheet";
import { CreateAccountSheet } from "./accounts/CreateAccountSheet";
import { matches, useAccounts, type AccountRow } from "./accounts/useAccounts";
import { LastSeen } from "./accounts/lastSeen";
import { useLastSeen } from "./accounts/useLastSeen";

const LABEL: Record<AccountType, string> = { customer: "Customers", vendor: "Vendors", rider: "Riders" };

export default function AccountsSection() {
  const { role } = useAdminSession();
  const { rows, loading, reload, vendorsWithoutLogin } = useAccounts();
  const [type, setType] = useState<AccountType>(() => {
    const t = new URLSearchParams(window.location.search).get("type");
    return t === "vendor" || t === "rider" ? t : "customer";
  });
  const [params] = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? ""); // the Activity page links here with a search
  const [selected, setSelected] = useState<{ type: AccountType; uid: string } | null>(null);
  const [creating, setCreating] = useState(false);

  const list = useMemo(() => rows[type].filter((r) => matches(r, q)), [rows, type, q]);
  // Last active for this tab's accounts (the 300 shown first), in one call.
  const { seen, loading: seenLoading } = useLastSeen(useMemo(() => rows[type].slice(0, 300).map((r) => r.uid), [rows, type]));
  // Re-derive from the latest rows so the sheet shows saved values after a reload.
  const row = selected ? rows[selected.type].find((r) => r.uid === selected.uid) : undefined;

  const columns: Column<AccountRow>[] = [
    { key: "name", header: "Name", cell: (r) => <span className="text-content">{r.name}</span>, sortValue: (r) => r.name.toLowerCase() },
    { key: "phone", header: "Phone", cell: (r) => <span className="font-mono text-[13px]">{r.phone || "—"}</span>, hideOnMobile: true },
    { key: "email", header: type === "rider" ? "Sign-in" : "Email", cell: (r) => <span className="text-content-secondary">{r.email || "—"}</span>, hideOnMobile: true },
    { key: "status", header: "Status", cell: (r) => <Badge tone={r.status.tone}>{r.status.label}</Badge>, sortValue: (r) => r.status.label },
    { key: "active", header: "Last active", cell: (r) => <LastSeen ms={seen[r.uid]?.lastMs} loading={seenLoading} />, sortValue: (r) => seen[r.uid]?.lastMs ?? 0 },
    { key: "created", header: "Joined", cell: (r) => dateTime(r.createdAt), sortValue: (r) => toDate(r.createdAt)?.getTime() ?? 0, hideOnMobile: true },
  ];

  return (
    <>
      <PageHeader
        title="Accounts"
        description="Every customer, vendor and rider in one place: edit their details, reset sign-ins, block them, or create an account for someone."
        actions={
          can(role, "accountsWrite") ? (
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Plus className="h-3.5 w-3.5" /> Create account
            </Button>
          ) : undefined
        }
      />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Tabs value={type} onChange={setType} items={(Object.keys(LABEL) as AccountType[]).map((k) => ({ key: k, label: LABEL[k], count: rows[k].length }))} />
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-content-muted" />
          <Input className="pl-8" placeholder="Search name, phone, email or id" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search accounts" />
        </div>
      </div>
      <Panel>
        <DataTable
          rows={list}
          columns={columns}
          rowKey={(r) => r.uid}
          loading={loading}
          onRowClick={(r) => setSelected({ type: r.type, uid: r.uid })}
          initialSort={{ key: "created", dir: "desc" }}
          empty={<EmptyState title={q ? "Nothing matches" : `No ${LABEL[type].toLowerCase()} yet`} description={q ? "Try a different name, phone or email." : undefined} />}
        />
      </Panel>
      {type === "customer" && rows.customer.length >= 500 && <p className="mt-2 text-xs text-content-muted">Showing the 500 most recently active customers. Search covers only these.</p>}
      {row && <AccountSheet key={row.uid} row={row} onClose={() => setSelected(null)} onSaved={reload} />}
      {creating && <CreateAccountSheet initial={type} vendorsWithoutLogin={vendorsWithoutLogin} onClose={() => setCreating(false)} onCreated={reload} />}
    </>
  );
}
