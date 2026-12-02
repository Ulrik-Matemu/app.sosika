import { useEffect, useMemo, useRef, useState } from "react";
import { collection, documentId, getDocs, limit, onSnapshot, orderBy, query, where } from "firebase/firestore";
import { Link } from "react-router-dom";
import { CheckCircle2, ExternalLink, XCircle, AlertTriangle } from "lucide-react";
import { db } from "../../../firebase";
import { Badge, Button, DataTable, Field, Input, PageHeader, Panel, PanelBody, PanelHeader, dateTime, int, timeAgo, toDate, notify, type Column, type Tone } from "../../../components/admin/ui";
import { TrendChart } from "../../../components/admin/charts";
import { addDays, dayLabel, dayList, eatDay } from "../../../components/admin/data/metrics";
import { adminRebuildMetrics } from "../../../services/workerApi";
import { useAdminStatusState } from "../lib/useStatus";
import { useHealthDoc } from "../lib/useHealthDoc";

function Check({ ok, warn, label, detail }: { ok: boolean; warn?: boolean; label: string; detail?: string }) {
  const Icon = ok ? CheckCircle2 : warn ? AlertTriangle : XCircle;
  const color = ok ? "text-emerald-ink" : warn ? "text-amber-ink" : "text-danger-ink";
  return (
    <li className="flex items-start gap-2.5 py-2">
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${color}`} />
      <div className="min-w-0">
        <p className="text-sm text-content">{label}</p>
        {detail && <p className="text-xs text-content-muted">{detail}</p>}
      </div>
    </li>
  );
}

/** Heartbeat freshness: fine within `okMin`, a warning until `badMin`, then a failure. */
const freshness = (v: unknown, okMin: number, badMin: number) => {
  const d = toDate(v);
  if (!d) return { ok: false, warn: false };
  const age = (Date.now() - d.getTime()) / 60000;
  return { ok: age <= okMin, warn: age > okMin && age <= badMin };
};

interface AuditRow {
  id: string;
  email?: string;
  action?: string;
  target?: string;
  at?: unknown;
}

function useHealthDays(n: number) {
  const [rows, setRows] = useState<{ day: string; errors: Record<string, number> }[]>([]);
  useEffect(() => {
    const to = eatDay();
    const from = addDays(to, -(n - 1));
    getDocs(query(collection(db, "health_daily"), where(documentId(), ">=", from), where(documentId(), "<=", to)))
      .then((s) => {
        const byDay = new Map(s.docs.map((d) => [d.id, (d.data().errors || {}) as Record<string, number>]));
        setRows(dayList(from, to).map((day) => ({ day, errors: byDay.get(day) || {} })));
      })
      .catch((e) => console.warn("[admin] health_daily failed:", e));
  }, [n]);
  return rows;
}

function useAudit() {
  const [rows, setRows] = useState<AuditRow[]>([]);
  useEffect(
    () =>
      onSnapshot(query(collection(db, "admin_audit"), orderBy("at", "desc"), limit(20)), (s) =>
        setRows(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AuditRow, "id">) })))
      ),
    []
  );
  return rows;
}

function RebuildMetrics() {
  const yesterday = addDays(eatDay(), -1);
  const [from, setFrom] = useState(addDays(yesterday, -29));
  const [to, setTo] = useState(yesterday);
  const [progress, setProgress] = useState<{ done: number; total: number; current?: string } | null>(null);
  const stop = useRef(false);

  const run = async () => {
    const list = dayList(from, to);
    if (list.length === 0 || list.length > 120) {
      notify.error("Pick 1 to 120 days, oldest first.");
      return;
    }
    stop.current = false;
    let orders = 0;
    for (let i = 0; i < list.length; i++) {
      if (stop.current) break;
      setProgress({ done: i, total: list.length, current: list[i] });
      try {
        orders += (await adminRebuildMetrics(list[i])).orders;
      } catch (e) {
        notify.error(`Stopped at ${list[i]}`, e);
        setProgress(null);
        return;
      }
    }
    setProgress(null);
    notify.success(stop.current ? "Rebuild stopped" : `Rebuilt ${list.length} days`, `${int(orders)} orders counted.`);
  };

  return (
    <Panel>
      <PanelHeader title="Rebuild metrics" description="Recompute finished days from orders, SMS and links (backfill, or after a fix). Oldest first, one day at a time." />
      <PanelBody className="space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="From">
            <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="w-40" />
          </Field>
          <Field label="To">
            <Input type="date" value={to} min={from} max={yesterday} onChange={(e) => setTo(e.target.value)} className="w-40" />
          </Field>
          {progress ? (
            <Button variant="danger" onClick={() => (stop.current = true)}>
              Stop
            </Button>
          ) : (
            <Button variant="primary" onClick={run}>
              Rebuild {dayList(from, to).length} days
            </Button>
          )}
        </div>
        {progress && (
          <div>
            <div className="mb-1 text-xs text-content-muted">
              {progress.current} · {progress.done} of {progress.total}
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-surface-3">
              <div className="h-full bg-sosika-cyan transition-all" style={{ width: `${(progress.done / progress.total) * 100}%` }} />
            </div>
          </div>
        )}
      </PanelBody>
    </Panel>
  );
}

export default function HealthSection() {
  const { status, error: statusError } = useAdminStatusState();
  const health = useHealthDoc();
  const errorDays = useHealthDays(14);
  const audit = useAudit();
  const [, force] = useState(0);
  useEffect(() => {
    const t = setInterval(() => force((x) => x + 1), 30_000);
    return () => clearInterval(t);
  }, []);

  const sweep = freshness(health?.sweepAt, 2, 10);
  const rollup = freshness(health?.rollupAt, 26 * 60, 50 * 60);
  const tags = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of errorDays) for (const [k, v] of Object.entries(d.errors)) m.set(k, (m.get(k) || 0) + v);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [errorDays]);

  const auditCols: Column<AuditRow>[] = [
    { key: "at", header: "When", cell: (r) => dateTime(r.at) },
    { key: "who", header: "Who", cell: (r) => r.email || "—", hideOnMobile: true },
    { key: "what", header: "Action", cell: (r) => <Badge tone={"neutral" as Tone}>{String(r.action || "").replace(/_/g, " ")}</Badge> },
    { key: "target", header: "Target", cell: (r) => <span className="font-mono text-xs">{r.target}</span>, hideOnMobile: true },
  ];

  return (
    <>
      <PageHeader
        title="Health"
        description="Is the Worker running, are the integrations set up, and what's going wrong."
        actions={
          <>
            <a href="https://dash.cloudflare.com/?to=/:account/workers/services/view/sosika-api/production/observability/logs" target="_blank" rel="noopener noreferrer">
              <Button size="sm">
                Worker logs <ExternalLink className="h-3.5 w-3.5" />
              </Button>
            </a>
            {status?.posthogUrl && (
              <a href={`${status.posthogUrl}/error_tracking`} target="_blank" rel="noopener noreferrer">
                <Button size="sm">
                  App errors <ExternalLink className="h-3.5 w-3.5" />
                </Button>
              </a>
            )}
          </>
        }
      />

      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Panel>
          <PanelHeader title="Background jobs" />
          <PanelBody>
            <ul className="divide-y divide-edge-1">
              <Check
                {...sweep}
                label="Order sweep (every minute)"
                detail={health?.sweepAt ? `last ran ${timeAgo(health.sweepAt)} · checked ${int(health.sweepCounts?.checked)} pending orders` : "no heartbeat yet"}
              />
              <Check
                {...rollup}
                label="Nightly metrics (00:10 EAT)"
                detail={health?.rollupAt ? `${health.rollupDay} finalised ${timeAgo(health.rollupAt)} · ${int(health.rollupOrders)} orders` : "hasn't run yet"}
              />
              <Check
                ok={typeof health?.smsBalance === "number"}
                warn={Boolean(health?.balanceAt)}
                label="SMS balance check (nightly)"
                detail={
                  health?.balanceAt
                    ? `${typeof health.smsBalance === "number" ? `${int(health.smsBalance)} credits` : "no number in SendAfrica's reply"} · ${timeAgo(health.balanceAt)}${health.smsBalanceError ? ` · ${health.smsBalanceError}` : ""}`
                    : "hasn't run yet"
                }
              />
            </ul>
            {health?.smsBalanceRaw && typeof health.smsBalance !== "number" && (
              <p className="mt-2 break-all rounded-md bg-surface-2 px-2 py-1.5 font-mono text-[11px] text-content-muted">SendAfrica replied: {health.smsBalanceRaw}</p>
            )}
          </PanelBody>
        </Panel>
        <Panel>
          <PanelHeader title="Integrations" />
          <PanelBody>
            {statusError && <p className="py-2 text-sm text-danger-ink">Couldn't reach the Worker, so integration status is unknown: {statusError}</p>}
            {!status && !statusError && <p className="py-2 text-sm text-content-muted">Checking…</p>}
            {status && (
            <ul className="divide-y divide-edge-1">
              <Check ok={Boolean(status?.smsConfigured)} label="SendAfrica SMS" detail={status?.smsConfigured ? `sender: ${status.smsSenderId || "SENDAFRICA (default)"}` : "no API key: SMS are logged, not sent"} />
              <Check
                ok={Boolean(status?.deliveryReportsConfigured)}
                warn={!status?.deliveryReportsConfigured}
                label="SMS delivery reports"
                detail={status?.deliveryReportsConfigured ? "SendAfrica tells us what reached phones" : "not set up: SMS show as accepted, not delivered"}
              />
              <Check ok={Boolean(status?.posthogConfigured)} warn={!status?.posthogConfigured} label="PostHog web analytics" detail={status?.posthogConfigured ? "Web page connected" : "Web page not connected"} />
            </ul>
            )}
            {status && <p className="mt-2 text-xs text-content-faint">Firebase project: {status.project}</p>}
          </PanelBody>
        </Panel>
      </div>

      <div className="mb-4 grid gap-4 lg:grid-cols-5">
        <Panel className="lg:col-span-3">
          <PanelHeader title="Worker errors per day" description={health?.lastError ? `Last: ${health.lastError.tag} · ${timeAgo(health.lastError.at)}` : "No errors recorded."} />
          <PanelBody>
            <TrendChart
              kind="bar"
              color="var(--viz-critical)"
              label="Errors"
              data={errorDays.map((d) => ({ day: dayLabel(d.day), errors: Object.values(d.errors).reduce((a, b) => a + b, 0) }))}
              x="day"
              y="errors"
              height={180}
            />
          </PanelBody>
        </Panel>
        <Panel className="lg:col-span-2">
          <PanelHeader title="By source (14 days)" />
          <PanelBody>
            {tags.length === 0 ? (
              <p className="py-4 text-center text-sm text-content-muted">Nothing went wrong.</p>
            ) : (
              <ul className="divide-y divide-edge-1 text-sm">
                {tags.map(([t, n]) => (
                  <li key={t} className="flex justify-between gap-3 py-2">
                    <span className="font-mono text-[13px] text-content-secondary">{t}</span>
                    <span className="tabular-nums text-content">{int(n)}</span>
                  </li>
                ))}
              </ul>
            )}
          </PanelBody>
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <RebuildMetrics />
        <Panel>
          <PanelHeader title="Admin activity" description="The latest changes made through the Worker." actions={<Link to="/admin/audit" className="text-xs text-accent-ink hover:underline">Full audit log</Link>} />
          <DataTable rows={audit} rowKey={(r) => r.id} columns={auditCols} pageSize={10} />
        </Panel>
      </div>
    </>
  );
}
