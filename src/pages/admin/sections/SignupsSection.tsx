/**
 * Sign-ups: people who asked to ride, and people who asked to send before we
 * opened. Read only. Names and phones stay on screen: no export, nothing in the
 * URL, and nothing logged (analytics are off under /admin).
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { MessageCircle, Phone, RefreshCw } from "lucide-react";
import { Badge, Button, DataTable, EmptyState, PageHeader, Panel, PanelHeader, Select, Skeleton, Tabs, dateTime, tzs, type Column } from "../../../components/admin/ui";
import { callWorker } from "../../../services/workerApi";
import {
  OUTSIDE,
  callUrl,
  cappedAt,
  chatUrl,
  filterRiders,
  filterSenders,
  townKey,
  type Overview,
  type RiderRow,
  type RiderTown,
  type SenderRow,
  type SenderTown,
} from "../lib/signups";

type Tab = "riders" | "senders";
type Load<T> = { data: T | null; error: string | null; loading: boolean };

/** Reads when the tab is first opened, then only on Refresh: each read is one audit entry. */
function useOverview<T>(path: string, open: boolean) {
  const [state, setState] = useState<Load<T>>({ data: null, error: null, loading: true });
  const started = useRef(false);
  const load = useCallback(async () => {
    setState((s) => ({ ...s, error: null, loading: true }));
    try {
      const data = await callWorker<T>(path, {}, { auth: true });
      setState({ data, error: null, loading: false });
    } catch (e) {
      setState({ data: null, error: e instanceof Error ? e.message : String(e), loading: false });
    }
  }, [path]);
  useEffect(() => {
    if (!open || started.current) return;
    started.current = true;
    void load();
  }, [open, load]);
  return { ...state, load };
}

const LANG: Record<string, string> = { sw: "Swahili", en: "English" };
const yesNo = (v: boolean) => <Badge tone={v ? "success" : "neutral"}>{v ? "Yes" : "No"}</Badge>;

const reach = "inline-flex h-11 items-center gap-1.5 rounded-lg px-2 text-accent-ink hover:bg-surface-2";

/** Tap the number to call, or the bubble for WhatsApp. */
function PhoneLinks({ phone }: { phone: string }) {
  return (
    <span className="inline-flex items-center whitespace-nowrap">
      <a className={`${reach} tabular-nums`} href={callUrl(phone)} aria-label={`Call ${phone}`}>
        <Phone className="h-3.5 w-3.5" />
        {phone}
      </a>
      <a className={`${reach} w-11 justify-center`} href={chatUrl(phone)} target="_blank" rel="noreferrer" aria-label={`WhatsApp ${phone}`}>
        <MessageCircle className="h-4 w-4" />
      </a>
    </span>
  );
}

/** On a phone the other columns are hidden, so they sit under the name. */
function Name({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="min-w-0 break-words">
      <p className="font-medium text-content">{name}</p>
      <p className="mt-0.5 text-xs text-content-muted sm:hidden">{children}</p>
    </div>
  );
}

function Counts({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <Panel className="mb-4">
      <PanelHeader title="By town" />
      <div className="overflow-x-auto px-4 pb-3">
        <table className="w-full text-sm" data-testid="town-counts">
          <thead>
            <tr className="border-b border-edge-2 text-xs text-content-muted">
              {head.map((h, i) => (
                <th key={h} className={`py-2 font-medium ${i ? "pl-3 text-right" : "text-left"}`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={String(row[0])} className="border-b border-edge-1 last:border-0 text-content-secondary">
                {row.map((cell, i) => (
                  <td key={i} className={`py-2 ${i ? "pl-3 text-right tabular-nums" : "break-words"}`}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

/** Loading, error and empty are the same for both tabs. */
function Frame<Row, Town>({ state, empty, children }: { state: Load<Overview<Row, Town>> & { load: () => void }; empty: string; children: (data: Overview<Row, Town>) => ReactNode }) {
  if (state.loading) {
    return (
      <div className="space-y-4" aria-busy="true" aria-label="Loading sign-ups">
        <Skeleton className="h-32" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  if (!state.data) {
    return (
      <Panel>
        <EmptyState title="Couldn't load the sign-ups" description={state.error} action={<Button onClick={() => void state.load()}>Try again</Button>} />
      </Panel>
    );
  }
  if (state.data.people === 0) {
    return (
      <Panel>
        <EmptyState title={empty} />
      </Panel>
    );
  }
  return <>{children(state.data)}</>;
}

function Notes({ data }: { data: Overview<unknown, unknown> }) {
  const capped = cappedAt(data);
  return (
    <>
      {data.truncated && <p className="mb-3 text-xs text-amber-ink">There are more records than are read at once: counts cover the newest only.</p>}
      {capped !== null && (
        <p className="mb-3 text-xs text-amber-ink">
          Only the newest {capped} of {data.total} are shown. Filters search those {capped}.
        </p>
      )}
      {!data.rows && <p className="text-xs text-content-muted">Your access level shows counts only. Support and owners see names and phone numbers.</p>}
    </>
  );
}

function TownSelect({ towns, value, onChange }: { towns: (string | null)[]; value: string | null; onChange: (v: string | null) => void }) {
  return (
    // "*" = every town; "" is the key for senders outside all of them.
    <Select className="h-11 max-w-[14rem]" value={value ?? "*"} onChange={(e) => onChange(e.target.value === "*" ? null : e.target.value)} aria-label="Filter by town">
      <option value="*">All towns</option>
      {towns.map((t) => (
        <option key={townKey(t)} value={townKey(t)}>
          {t ?? OUTSIDE}
        </option>
      ))}
    </Select>
  );
}

function List<T>({ rows, columns, bar }: { rows: T[]; columns: Column<T>[]; bar: ReactNode }) {
  const ids = new Map(rows.map((r, i) => [r, String(i)]));
  return (
    <Panel>
      <div className="flex flex-wrap items-center gap-3 border-b border-edge-2 p-3">
        {bar}
        <span className="ml-auto text-xs text-content-muted" data-testid="shown">
          {rows.length} shown
        </span>
      </div>
      <DataTable rows={rows} rowKey={(r) => ids.get(r)!} columns={columns} empty={<EmptyState title="No one matches these filters" />} />
    </Panel>
  );
}

const riderColumns: Column<RiderRow>[] = [
  {
    key: "name",
    header: "Name",
    className: "px-3",
    cell: (r) => (
      <Name name={r.name}>
        {r.town} · motorcycle {r.hasMotorcycle ? "yes" : "no"} · licence {r.hasLicence ? "yes" : "no"} · {LANG[r.lang ?? ""] ?? "—"} · {dateTime(r.updatedAt)}
      </Name>
    ),
  },
  { key: "phone", header: "Phone", className: "px-2", cell: (r) => <PhoneLinks phone={r.phone} /> },
  { key: "town", header: "Town", cell: (r) => r.town, sortValue: (r) => townKey(r.town), hideOnMobile: true },
  { key: "bike", header: "Motorcycle", cell: (r) => yesNo(r.hasMotorcycle), hideOnMobile: true },
  { key: "licence", header: "Licence", cell: (r) => yesNo(r.hasLicence), hideOnMobile: true },
  { key: "lang", header: "Language", cell: (r) => LANG[r.lang ?? ""] ?? "—", hideOnMobile: true },
  { key: "updated", header: "Last updated", cell: (r) => dateTime(r.updatedAt), sortValue: (r) => r.updatedAt, hideOnMobile: true },
];

function Riders({ data }: { data: Overview<RiderRow, RiderTown> }) {
  const [town, setTown] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  return (
    <>
      <Counts head={["Town", "People", "Motorcycle", "Licence"]} rows={data.byTown.map((t) => [t.town, t.people, t.withMotorcycle, t.withLicence])} />
      <Notes data={data} />
      {data.rows && (
        <List
          rows={filterRiders(data.rows, { town, ready })}
          columns={riderColumns}
          bar={
            <>
              <TownSelect towns={data.byTown.map((t) => t.town)} value={town} onChange={setTown} />
              <label className="inline-flex min-h-11 items-center gap-2 text-sm text-content-secondary">
                <input type="checkbox" className="h-4 w-4 accent-sosika-cyan" checked={ready} onChange={(e) => setReady(e.target.checked)} />
                Has motorcycle and licence
              </label>
            </>
          }
        />
      )}
    </>
  );
}

const KIND = { interest: "Left a number", request: "Priced a delivery" } as const;
const wanted = (r: SenderRow) => [r.itemType, r.fee ? tzs(r.fee) : null].filter(Boolean).join(", ");

const senderColumns: Column<SenderRow>[] = [
  {
    key: "name",
    header: "Name",
    className: "px-3",
    cell: (r) => (
      <Name name={r.name}>
        {r.town ?? OUTSIDE} · {KIND[r.kind]}
        {wanted(r) && ` · ${wanted(r)}`} · {LANG[r.lang ?? ""] ?? "—"} · {dateTime(r.createdAt)}
      </Name>
    ),
  },
  { key: "phone", header: "Phone", className: "px-2", cell: (r) => <PhoneLinks phone={r.phone} /> },
  { key: "town", header: "Town", cell: (r) => r.town ?? OUTSIDE, sortValue: (r) => townKey(r.town), hideOnMobile: true },
  { key: "kind", header: "What they did", cell: (r) => KIND[r.kind], hideOnMobile: true },
  { key: "item", header: "Item and price", cell: (r) => wanted(r) || "—", hideOnMobile: true },
  { key: "lang", header: "Language", cell: (r) => LANG[r.lang ?? ""] ?? "—", hideOnMobile: true },
  { key: "date", header: "When", cell: (r) => dateTime(r.createdAt), sortValue: (r) => r.createdAt, hideOnMobile: true },
];

function Senders({ data }: { data: Overview<SenderRow, SenderTown> }) {
  const [town, setTown] = useState<string | null>(null);
  const [kind, setKind] = useState<SenderRow["kind"] | "">("");
  return (
    <>
      <Counts head={["Town", "People"]} rows={data.byTown.map((t) => [t.town ?? OUTSIDE, t.people])} />
      <Notes data={data} />
      {data.rows && (
        <List
          rows={filterSenders(data.rows, { town, kind })}
          columns={senderColumns}
          bar={
            <>
              <TownSelect towns={data.byTown.map((t) => t.town)} value={town} onChange={setTown} />
              <Select className="h-11 max-w-[14rem]" value={kind} onChange={(e) => setKind(e.target.value as SenderRow["kind"] | "")} aria-label="Filter by what they did">
                <option value="">Everything they did</option>
                <option value="request">{KIND.request}</option>
                <option value="interest">{KIND.interest}</option>
              </Select>
            </>
          }
        />
      )}
    </>
  );
}

export default function SignupsSection() {
  const [tab, setTab] = useState<Tab>("riders");
  const riders = useOverview<Overview<RiderRow, RiderTown>>("/admin/delivery/rider-interest-overview", tab === "riders");
  const senders = useOverview<Overview<SenderRow, SenderTown>>("/admin/delivery/interest-overview", tab === "senders");
  const current = tab === "riders" ? riders : senders;

  return (
    <>
      <PageHeader
        title="Sign-ups"
        description="People waiting for delivery to start. Seeing names and phone numbers is recorded in the audit log."
        actions={
          <>
            <Tabs value={tab} onChange={setTab} items={[{ key: "riders", label: "Riders" }, { key: "senders", label: "Senders" }]} />
            <Button size="sm" disabled={current.loading} onClick={() => void current.load()}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
          </>
        }
      />
      {/* A tab stays mounted once it has data, so switching keeps its filters. */}
      {(tab === "riders" || riders.data) && (
        <div hidden={tab !== "riders"}>
          <Frame state={riders} empty="No riders have signed up yet">
            {(data) => <Riders data={data} />}
          </Frame>
        </div>
      )}
      {(tab === "senders" || senders.data) && (
        <div hidden={tab !== "senders"}>
          <Frame state={senders} empty="No senders have signed up yet">
            {(data) => <Senders data={data} />}
          </Frame>
        </div>
      )}
    </>
  );
}
