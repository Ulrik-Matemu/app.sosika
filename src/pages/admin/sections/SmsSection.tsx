import { useEffect, useMemo, useState } from "react";
import { collection, limit, onSnapshot, orderBy, query, where } from "firebase/firestore";
import { RefreshCw } from "lucide-react";
import { db } from "../../../firebase";
import { Badge, Button, DataTable, PageHeader, Panel, PanelBody, PanelHeader, StatTile, Tabs, dateTime, duration, int, orderCode, pct, timeAgo, notify, useConfirm, type Column } from "../../../components/admin/ui";
import { StackedBars } from "../../../components/admin/charts";
import { dayLabel, median, useRecentDays, type SmsBucket } from "../../../components/admin/data/metrics";
import { adminSmsBalance } from "../../../services/workerApi";
import { useAdminStatus } from "../lib/useStatus";
import { useHealthDoc } from "../lib/useHealthDoc";
import { useAdminSession } from "../../../components/my-components/adminSession";
import { can } from "../../../lib/adminRole";
import { MessagesTab } from "./sms/MessagesTab";
import { RoutingTab } from "./sms/RoutingTab";
import { TimingTab } from "./sms/TimingTab";
import { useSmsControl, type SmsControl } from "./sms/useSmsControl";

const ROLE_LABEL: Record<string, string> = { customer: "Customers", vendor: "Vendors", admin: "Ops (you)", rider: "Riders" };

export function smsKeyLabel(key: string): string {
  if (key.startsWith("ops_vsms_failed")) return "Ops: vendor SMS didn't arrive";
  if (key.startsWith("admin_resend")) return "Admin re-send to vendor";
  if (key.startsWith("vendor_remind_")) return "Vendor extra reminder";
  return (
    {
      placed: "New order (customer, vendor, ops)",
      cust_accepted: "Customer: order accepted",
      cust_declined: "Customer: order declined",
      cust_expired: "Customer: no reply, cancelled",
      ops_expired: "Ops: order expired",
      vendor_remind: "Vendor reminder",
      ops_alert: "Ops: vendor hasn't replied",
      cust_ready: "Customer: order ready",
      cust_out: "Customer: on the way",
      cust_delivered: "Customer: delivered",
      cust_cancelled: "Customer: cancelled",
      admin_test: "Test SMS (from this console)",
      rider_job: "Rider: job available",
      rider_assigned: "Rider: order assigned",
      rider_approved: "Rider: approved",
      rider_rejected: "Rider: not approved",
      rider_resubmit: "Rider: asked to resubmit documents",
      delivery_code: "Customer: delivery code",
      low_balance: "Ops: low SMS balance",
    }[key] || key
  );
}

interface SmsRecord {
  id: string;
  orderId?: string | null;
  key?: string;
  role?: string;
  toTail?: string;
  status?: string;
  error?: string | null;
  sentAt?: unknown;
}

function useSmsProblems() {
  const [rows, setRows] = useState<SmsRecord[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, "sms_messages"), where("status", "in", ["failed", "send_failed"]), orderBy("sentAt", "desc"), limit(50)),
        (s) => {
          setRows(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<SmsRecord, "id">) })));
          setLoading(false);
        },
        () => setLoading(false)
      ),
    []
  );
  return { rows, loading };
}

const addBucket = (a: SmsBucket, b?: Partial<SmsBucket>): SmsBucket => ({
  sent: a.sent + (b?.sent || 0),
  accepted: a.accepted + (b?.accepted || 0),
  delivered: a.delivered + (b?.delivered || 0),
  failed: a.failed + (b?.failed || 0),
  send_failed: a.send_failed + (b?.send_failed || 0),
  credits: a.credits + (b?.credits || 0),
});
const EMPTY: SmsBucket = { sent: 0, accepted: 0, delivered: 0, failed: 0, send_failed: 0, credits: 0 };

function DeliveryTab() {
  const [span, setSpan] = useState<"7" | "30" | "90">("30");
  const { days, loading, missingDays } = useRecentDays(Number(span));
  const status = useAdminStatus();
  const health = useHealthDoc();
  const problems = useSmsProblems();
  const [checking, setChecking] = useState(false);
  const reports = status?.deliveryReportsConfigured === true;

  const total = days.reduce((a, d) => addBucket(a, d.m?.sms), EMPTY);
  const byRole = useMemo(() => {
    const m = new Map<string, SmsBucket>();
    for (const d of days) for (const [k, v] of Object.entries(d.m?.sms?.byRole || {})) m.set(k, addBucket(m.get(k) || EMPTY, v));
    return [...m.entries()].map(([key, b]) => ({ key, ...b }));
  }, [days]);
  const byKey = useMemo(() => {
    const m = new Map<string, SmsBucket>();
    for (const d of days)
      for (const [k, v] of Object.entries(d.m?.sms?.byKey || {})) {
        const g = k.startsWith("ops_vsms_failed") ? "ops_vsms_failed" : k.startsWith("admin_resend") ? "admin_resend" : k;
        m.set(g, addBucket(m.get(g) || EMPTY, v));
      }
    return [...m.entries()].map(([key, b]) => ({ key, ...b })).sort((a, b) => b.sent - a.sent);
  }, [days]);
  const errors = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of days) for (const [k, v] of Object.entries(d.m?.sms?.errors || {})) m.set(k, (m.get(k) || 0) + v);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  }, [days]);

  const chart = days.map((d) => ({
    day: dayLabel(d.day),
    delivered: d.m?.sms?.delivered || 0,
    accepted: d.m?.sms?.accepted || 0,
    failed: d.m?.sms?.failed || 0,
    notSent: d.m?.sms?.send_failed || 0,
  }));
  const series = [
    ...(reports ? [{ key: "delivered", label: "Delivered to phone", color: "var(--viz-good)" }] : []),
    { key: "accepted", label: reports ? "Accepted, no report yet" : "Accepted by SendAfrica", color: "var(--viz-1)" },
    ...(reports ? [{ key: "failed", label: "Not delivered", color: "var(--viz-critical)" }] : []),
    { key: "notSent", label: "Not sent (error or cap)", color: "var(--viz-warning)" },
  ];

  const refreshBalance = async () => {
    setChecking(true);
    try {
      const r = await adminSmsBalance();
      if (r.balance === null) notify.info("Balance checked", r.error ? `SendAfrica said: ${r.error}` : "Couldn't read a number from SendAfrica's reply; see Health.");
      else notify.success(`SMS balance: ${r.balance.toLocaleString("en-US")}`);
    } catch (e) {
      notify.error("Couldn't check the balance", e);
    } finally {
      setChecking(false);
    }
  };

  const bucketCols = (labelOf: (k: string) => string): Column<SmsBucket & { key: string }>[] => [
    { key: "k", header: "", cell: (r) => <span className="text-content">{labelOf(r.key)}</span> },
    { key: "sent", header: "Sent", align: "right", cell: (r) => int(r.sent), sortValue: (r) => r.sent },
    ...(reports ? [{ key: "del", header: "Delivered", align: "right" as const, cell: (r: SmsBucket) => pct(r.delivered, r.delivered + r.failed + r.accepted), sortValue: (r: SmsBucket) => r.delivered }] : []),
    { key: "fail", header: "Problems", align: "right", cell: (r) => int(r.failed + r.send_failed), sortValue: (r) => r.failed + r.send_failed },
    { key: "cr", header: "Credits", align: "right", cell: (r) => int(r.credits), sortValue: (r) => r.credits, hideOnMobile: true },
  ];

  const problemCols: Column<SmsRecord>[] = [
    { key: "at", header: "When", cell: (r) => dateTime(r.sentAt) },
    { key: "order", header: "Order", cell: (r) => (r.orderId ? <span className="font-mono text-[13px]">{orderCode(r.orderId)}</span> : "—") },
    { key: "to", header: "To", cell: (r) => `${ROLE_LABEL[r.role || ""] || r.role || "—"} ···${r.toTail || ""}` },
    { key: "msg", header: "Message", cell: (r) => smsKeyLabel(r.key || ""), hideOnMobile: true },
    { key: "err", header: "Problem", cell: (r) => <Badge tone={r.status === "failed" ? "danger" : "warning"}>{r.error || r.status}</Badge> },
  ];

  return (
    <>
      <PageHeader
        title="SMS"
        description="Every SMS Sosika sends: who got it, whether it arrived, and what it cost."
        actions={<Tabs value={span} onChange={setSpan} items={[{ key: "7", label: "7 days" }, { key: "30", label: "30 days" }, { key: "90", label: "90 days" }]} />}
      />

      {status && !reports && (
        <p className="mb-4 rounded-lg border border-edge-2 bg-surface-1 px-3 py-2 text-xs text-content-muted">
          Delivery reports aren't set up, so these numbers show what SendAfrica <em>accepted</em>, not what reached phones. SendAfrica registers the webhook through
          their API or support; the steps are in docs/infrastructure-plan.md (A1).
        </p>
      )}
      {missingDays.length > 0 && !loading && (
        <p className="mb-4 text-xs text-content-muted">
          {missingDays.length} earlier day{missingDays.length === 1 ? " has" : "s have"} no rollup yet. Use Health → Rebuild metrics to fill them in.
        </p>
      )}

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="SMS sent" value={loading ? "…" : int(total.sent)} hint={`${int(total.credits)} credits`} />
        <StatTile
          label={reports ? "Delivered" : "Accepted by SendAfrica"}
          value={loading ? "…" : reports ? pct(total.delivered, total.delivered + total.failed + total.accepted, 1) : pct(total.accepted + total.delivered + total.failed, total.sent, 1)}
          hint={reports ? `typically ${duration(median(days.map((d) => d.m?.sms?.deliveryP50Sec).filter((n): n is number => typeof n === "number")))} to arrive` : "the rest hit an error or the hourly cap"}
        />
        <StatTile label="Problems" value={loading ? "…" : int(total.failed + total.send_failed)} hint="not sent or not delivered" />
        <StatTile
          label="SMS balance"
          value={health?.smsBalance !== undefined && health?.smsBalance !== null ? int(health.smsBalance) : "—"}
          hint={
            <span className="inline-flex items-center gap-1.5">
              {health?.balanceAt ? `checked ${timeAgo(health.balanceAt)}` : "not checked yet"}
              <button type="button" onClick={refreshBalance} disabled={checking} className="text-content-muted hover:text-content" title="Check now">
                <RefreshCw className={checking ? "h-3 w-3 animate-spin" : "h-3 w-3"} />
              </button>
            </span>
          }
        />
      </div>

      <Panel className="mb-4">
        <PanelHeader title="SMS per day" description="By outcome. Days are East Africa Time; today is live." />
        <PanelBody>
          <StackedBars data={chart} x="day" series={series} />
        </PanelBody>
      </Panel>

      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Panel>
          <PanelHeader title="By recipient" />
          <DataTable rows={byRole} rowKey={(r) => r.key} columns={bucketCols((k) => ROLE_LABEL[k] || k)} initialSort={{ key: "sent", dir: "desc" }} />
        </Panel>
        <Panel>
          <PanelHeader title="Top problems" description="Errors from SendAfrica, the network, or Sosika's hourly caps." />
          <PanelBody>
            {errors.length === 0 ? (
              <p className="py-4 text-center text-sm text-content-muted">No problems in this period.</p>
            ) : (
              <ul className="divide-y divide-edge-1 text-sm">
                {errors.map(([e, n]) => (
                  <li key={e} className="flex items-center justify-between gap-3 py-2">
                    <span className="truncate font-mono text-[13px] text-content-secondary">{e}</span>
                    <span className="tabular-nums text-content">{int(n)}</span>
                  </li>
                ))}
              </ul>
            )}
          </PanelBody>
        </Panel>
      </div>

      <Panel className="mb-4">
        <PanelHeader title="By message" />
        <DataTable rows={byKey} rowKey={(r) => r.key} columns={bucketCols(smsKeyLabel)} initialSort={{ key: "sent", dir: "desc" }} />
      </Panel>

      <Panel>
        <PanelHeader title="Recent problems" description="The latest 50 SMS that weren't sent or weren't delivered, live." />
        <DataTable rows={problems.rows} rowKey={(r) => r.id} columns={problemCols} loading={problems.loading} />
      </Panel>
    </>
  );
}


type View = "delivery" | "routing" | "messages" | "timing";

/** Sticky strip while there are unsaved changes. */
function SaveBar({ ctl }: { ctl: SmsControl }) {
  const confirm = useConfirm();
  if (!ctl.dirty) return null;
  const save = async () => {
    const d = ctl.draft!;
    if (d.paused && !ctl.state!.config.paused) {
      const ok = await confirm({ title: "Pause all SMS?", description: "No customer, vendor or ops SMS will go out until you switch this off again.", confirmLabel: "Pause SMS", tone: "danger" });
      if (!ok) return;
    }
    await ctl.save();
  };
  return (
    <div className="sticky bottom-3 z-20 mt-4 flex items-center justify-between gap-3 rounded-xl border border-edge-2 bg-elevated px-4 py-2.5 shadow-lg">
      <p className="text-sm text-content">You have unsaved changes.</p>
      <div className="flex gap-2">
        <Button size="sm" onClick={ctl.discard} disabled={ctl.saving}>
          Discard
        </Button>
        <Button size="sm" variant="primary" onClick={save} loading={ctl.saving}>
          Save changes
        </Button>
      </div>
    </div>
  );
}

export default function SmsSection() {
  const ctl = useSmsControl();
  const { role } = useAdminSession();
  const readOnly = !can(role, "settingsWrite");
  const [view, setView] = useState<View>("delivery");
  const [selected, setSelected] = useState("placed.ops");
  const edit = (id: string) => {
    setSelected(id);
    setView("messages");
  };
  const saved = ctl.state?.config;

  return (
    <>
      <Tabs
        className="mb-4"
        value={view}
        onChange={setView}
        items={[
          { key: "delivery", label: "Delivery" },
          { key: "routing", label: "Routing" },
          { key: "messages", label: "Messages" },
          { key: "timing", label: "Timing & safety" },
        ]}
      />
      {saved?.paused && <p className="mb-4 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-sm text-danger-ink">SMS are paused: nothing is being sent. Switch it off under Timing &amp; safety.</p>}
      {saved?.dryRun && !saved.paused && <p className="mb-4 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-sm text-amber-ink">Dry run is on: SMS are logged but not sent.</p>}
      {ctl.state && !ctl.state.smsConfigured && <p className="mb-4 rounded-lg border border-edge-2 bg-surface-1 px-3 py-2 text-xs text-content-muted">This Worker has no SendAfrica key, so no real SMS go out from here.</p>}

      {view === "delivery" && <DeliveryTab />}
      {view !== "delivery" && ctl.error && (
        <Panel>
          <PanelBody>
            <p className="text-sm text-danger-ink">{ctl.error}</p>
            <Button className="mt-3" size="sm" onClick={ctl.reload}>
              Try again
            </Button>
          </PanelBody>
        </Panel>
      )}
      {view !== "delivery" && !ctl.error && !ctl.state && <p className="text-sm text-content-muted">Loading…</p>}
      {readOnly && view !== "delivery" && <p className="mb-4 rounded-lg border border-edge-2 bg-surface-1 px-3 py-2 text-xs text-content-muted">Your access level ({role}) can look at these settings but not change them. Ask an owner.</p>}
      {ctl.state && ctl.draft && view === "routing" && (
        <fieldset disabled={readOnly} className="contents">
          <PageHeader title="SMS routing" description="Who is texted for each thing that happens to an order." />
          <RoutingTab ctl={ctl} onEdit={edit} />
        </fieldset>
      )}
      {ctl.state && ctl.draft && view === "messages" && (
        <fieldset disabled={readOnly} className="contents">
          <PageHeader title="SMS messages" description="The wording of every SMS. Variables like {{code}} are filled in from the order." />
          <MessagesTab ctl={ctl} selected={selected} onSelect={setSelected} />
        </fieldset>
      )}
      {ctl.state && ctl.draft && view === "timing" && (
        <fieldset disabled={readOnly} className="contents">
          <PageHeader title="Timing & safety" description="Reminder timing, hourly limits, and emergency switches." />
          <TimingTab ctl={ctl} />
        </fieldset>
      )}
      {!readOnly && <SaveBar ctl={ctl} />}
    </>
  );
}
