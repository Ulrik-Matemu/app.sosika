import { useEffect, useMemo, useRef, useState } from "react";
import { collection, getDocs, limit, orderBy, query } from "firebase/firestore";
import { RotateCcw, Send } from "lucide-react";
import { db } from "../../../../firebase";
import { Badge, Button, Input, Panel, PanelBody, PanelHeader, Textarea, DataTable, dateTime, notify, type Column } from "../../../../components/admin/ui";
import { adminSmsPreview, adminSmsTest, type SmsCatalogEntry, type SmsConfigData, type SmsTemplateCheck } from "../../../../services/workerApi";
import { EVENT_LABEL, isOn, ROLE_NAME, type SmsControl } from "./useSmsControl";

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function Editor({ entry, ctl }: { entry: SmsCatalogEntry; ctl: SmsControl }) {
  const cfg = ctl.draft!;
  const text = cfg.templates[entry.id] ?? entry.default;
  const customised = cfg.templates[entry.id] !== undefined;
  const area = useRef<HTMLTextAreaElement>(null);
  const [check, setCheck] = useState<SmsTemplateCheck | null>(null);
  const [testTo, setTestTo] = useState("");
  const [sending, setSending] = useState(false);
  const debounced = useDebounced(text, 300);

  useEffect(() => {
    let live = true;
    adminSmsPreview(entry.id, debounced)
      .then((r) => live && setCheck(r))
      .catch(() => live && setCheck(null));
    return () => {
      live = false;
    };
  }, [entry.id, debounced]);

  const setText = (next: string) =>
    ctl.update((c) => {
      const templates = { ...c.templates };
      if (next === entry.default) delete templates[entry.id];
      else templates[entry.id] = next;
      return { ...c, templates };
    });

  const insert = (name: string) => {
    const el = area.current;
    const tag = `{{${name}}}`;
    if (!el) return setText(text + tag);
    const { selectionStart: a, selectionEnd: b } = el;
    setText(text.slice(0, a) + tag + text.slice(b));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(a + tag.length, a + tag.length);
    });
  };

  const sendTest = async () => {
    setSending(true);
    try {
      const r = await adminSmsTest(entry.id, testTo, text);
      if (r.success) notify.success("Test SMS sent", "It uses sample values, not a real order.");
      else if (r.reason === "no-api-key") notify.info("SMS isn't configured on this Worker", "There's no SendAfrica key here, so nothing was sent.");
      else if (r.reason === "rate-capped") notify.info("Test limit reached", "10 test SMS per hour.");
      else notify.error("The test didn't go out", r.error || "unknown error");
    } catch (e) {
      notify.error("Couldn't send the test", e);
    } finally {
      setSending(false);
    }
  };

  return (
    <Panel>
      <PanelHeader
        title={entry.label}
        description={
          <>
            <span className="font-medium">{ROLE_NAME[entry.role]}</span>, {entry.trigger}
          </>
        }
        actions={
          <Button size="sm" onClick={() => setText(entry.default)} disabled={!customised}>
            <RotateCcw className="h-3.5 w-3.5" /> Reset to default
          </Button>
        }
      />
      <PanelBody className="space-y-4">
        {!isOn(cfg, entry) && <p className="rounded-lg border border-edge-2 bg-surface-1 px-3 py-2 text-xs text-content-muted">This message is switched off in Routing. You can still edit it.</p>}
        {!entry.wired && <p className="rounded-lg border border-edge-2 bg-surface-1 px-3 py-2 text-xs text-content-muted">Nothing sends this yet: it starts working when rider dispatch launches.</p>}

        <div>
          <Textarea ref={area} value={text} onChange={(e) => setText(e.target.value)} rows={6} className="font-mono text-[13px]" aria-label="Message text" spellCheck={false} />
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-content-muted">Insert:</span>
            {entry.vars.length === 0 && <span className="text-xs text-content-muted">no variables for this message</span>}
            {entry.vars.map((v) => (
              <button key={v.name} type="button" onClick={() => insert(v.name)} title={`${v.hint} (e.g. ${v.sample || "empty"})`} className="rounded-md border border-edge-2 bg-surface-1 px-1.5 py-0.5 font-mono text-xs text-content-secondary hover:bg-surface-2">
                {`{{${v.name}}}`}
              </button>
            ))}
          </div>
        </div>

        {check && (
          <div className="space-y-2">
            {check.errors.map((e) => (
              <p key={e} className="text-sm text-danger-ink">
                {e}
              </p>
            ))}
            {check.warnings.map((w) => (
              <p key={w} className="text-sm text-amber-ink">
                {w}
              </p>
            ))}
            <div>
              <p className="mb-1 text-xs font-medium uppercase tracking-wide text-content-muted">
                Preview <Badge tone={check.segments > entry.targetSegments ? "warning" : "neutral"} className="ml-1 normal-case">{check.segments} SMS part{check.segments === 1 ? "" : "s"}</Badge>
              </p>
              <pre className="whitespace-pre-wrap rounded-2xl rounded-bl-sm border border-edge-2 bg-surface-1 p-3 text-sm text-content">{check.preview}</pre>
              <p className="mt-1 text-xs text-content-muted">Sample values; real messages vary in length. Billing is per part (160 characters, then 153 each).</p>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-end gap-2 border-t border-edge-2 pt-3">
          <div className="w-44">
            <label className="mb-1 block text-xs text-content-muted" htmlFor="sms-test-to">Send a test to</label>
            <Input id="sms-test-to" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="0712345678" inputMode="tel" />
          </div>
          <Button onClick={sendTest} loading={sending} disabled={!testTo.trim() || (check !== null && !check.ok)}>
            <Send className="h-3.5 w-3.5" /> Send test
          </Button>
          <p className="text-xs text-content-muted">One real SMS with sample values, uses your draft text (no need to save first).</p>
        </div>
      </PanelBody>
    </Panel>
  );
}

interface HistoryRow {
  id: string;
  at?: unknown;
  email?: string | null;
  before: SmsConfigData;
  after: SmsConfigData;
}

function History({ ctl }: { ctl: SmsControl }) {
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  useEffect(() => {
    getDocs(query(collection(db, "admin_config_history"), orderBy("at", "desc"), limit(15)))
      .then((s) => setRows(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<HistoryRow, "id">) }))))
      .catch(() => setRows([]));
  }, [ctl.state?.config]);

  const summary = (r: HistoryRow) => {
    const ids = new Set([...Object.keys(r.before?.templates ?? {}), ...Object.keys(r.after?.templates ?? {})]);
    const wording = [...ids].filter((id) => r.before?.templates?.[id] !== r.after?.templates?.[id]).length;
    const rids = new Set([...Object.keys(r.before?.routes ?? {}), ...Object.keys(r.after?.routes ?? {})]);
    const routing = [...rids].filter((id) => r.before?.routes?.[id] !== r.after?.routes?.[id]).length;
    const parts = [wording && `${wording} wording`, routing && `${routing} on/off`].filter(Boolean);
    return parts.length ? parts.join(", ") : "other settings";
  };

  const cols: Column<HistoryRow>[] = [
    { key: "at", header: "When", cell: (r) => dateTime(r.at) },
    { key: "who", header: "Who", cell: (r) => r.email || "—", hideOnMobile: true },
    { key: "what", header: "Changed", cell: summary },
    {
      key: "restore",
      header: "",
      align: "right",
      cell: (r) => (
        <Button size="sm" onClick={() => { ctl.update(() => r.before); notify.info("Loaded the earlier version", "Review it, then Save to make it live."); }}>
          Restore the version before
        </Button>
      ),
    },
  ];

  return (
    <Panel>
      <PanelHeader title="History" description="Every save is kept. Restoring loads the earlier settings into the editor; nothing changes until you save." />
      <DataTable rows={rows ?? []} rowKey={(r) => r.id} columns={cols} loading={rows === null} pageSize={8} empty="No saves yet." />
    </Panel>
  );
}

export function MessagesTab({ ctl, selected, onSelect }: { ctl: SmsControl; selected: string; onSelect: (id: string) => void }) {
  const catalog = ctl.state!.catalog;
  const cfg = ctl.draft!;
  const entry = catalog.find((e) => e.id === selected) ?? catalog[0];
  const groups = useMemo(() => {
    const m = new Map<string, SmsCatalogEntry[]>();
    for (const e of catalog) m.set(e.event, [...(m.get(e.event) ?? []), e]);
    return [...m.entries()];
  }, [catalog]);

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[17rem_1fr]">
        <Panel className="max-h-60 overflow-y-auto lg:max-h-[36rem]">
          {groups.map(([ev, list]) => (
            <div key={ev} className="border-b border-edge-1 last:border-0">
              <p className="px-3 pt-2.5 text-[11px] font-medium uppercase tracking-wide text-content-muted">{EVENT_LABEL[ev] || ev}</p>
              {list.map((e) => (
                <button key={e.id} type="button" onClick={() => onSelect(e.id)} className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm ${e.id === entry.id ? "bg-surface-2 text-content" : "text-content-secondary hover:bg-surface-1"}`}>
                  <span className="min-w-0 truncate">
                    <span className="text-content-muted">{ROLE_NAME[e.role]}:</span> {e.label}
                  </span>
                  <span className="flex shrink-0 gap-1">
                    {cfg.templates[e.id] !== undefined && <Badge tone="accent">edited</Badge>}
                    {!isOn(cfg, e) && <Badge>off</Badge>}
                  </span>
                </button>
              ))}
            </div>
          ))}
        </Panel>
        <Editor key={entry.id} entry={entry} ctl={ctl} />
      </div>
      <History ctl={ctl} />
    </div>
  );
}
