import { useMemo, useState } from "react";
import { Plus, X } from "lucide-react";
import { Badge, Button, Input, Panel, PanelBody, PanelHeader, Select, Switch } from "../../../../components/admin/ui";
import { useVendors } from "../../../../components/admin/data/vendors";
import type { SmsCatalogEntry } from "../../../../services/workerApi";
import { EVENT_LABEL, isOn, ROLE_NAME, type SmsControl } from "./useSmsControl";

const ROLES = ["customer", "vendor", "ops", "rider"] as const;

/** Events in the order they happen to an order. */
const EVENT_ORDER = ["placed", "vendor_remind", "ops_alert", "vendor_sms_failed", "accepted", "declined", "expired", "ready", "out_for_delivery", "delivered", "cancelled", "delivery_code", "low_balance", "rider_job_available", "rider_assigned", "rider_approved", "rider_rejected"];

function Cell({ entries, ctl, onEdit }: { entries: SmsCatalogEntry[]; ctl: SmsControl; onEdit: (id: string) => void }) {
  if (entries.length === 0) return <span className="text-content-faint">—</span>;
  const cfg = ctl.draft!;
  return (
    <div className="space-y-1.5">
      {entries.map((e) => {
        const on = isOn(cfg, e);
        return (
          <div key={e.id} className="flex items-center gap-2">
            <Switch
              checked={on}
              label={`${e.label}: ${on ? "on" : "off"}`}
              onChange={(v) => ctl.update((c) => ({ ...c, routes: { ...c.routes, [e.id]: v } }))}
            />
            <button type="button" onClick={() => onEdit(e.id)} className="min-w-0 text-left text-xs text-content-secondary hover:text-content hover:underline" title="Edit the wording">
              {entries.length > 1 ? e.label : "Edit text"}
              {cfg.templates[e.id] && <span className="ml-1 text-accent-ink">· edited</span>}
            </button>
          </div>
        );
      })}
    </div>
  );
}

function OpsPhones({ ctl }: { ctl: SmsControl }) {
  const [value, setValue] = useState("");
  const phones = ctl.draft!.opsPhones;
  const add = () => {
    const v = value.trim();
    if (!v) return;
    ctl.update((c) => ({ ...c, opsPhones: [...c.opsPhones, v] }));
    setValue("");
  };
  return (
    <Panel>
      <PanelHeader title="Who counts as ops" description="Every ops message (new-order notice, vendor not answering, expiry, low balance) goes to all of these. Empty uses the built-in Sosika number." />
      <PanelBody className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {phones.length === 0 && <Badge>Built-in number</Badge>}
          {phones.map((p, i) => (
            <span key={`${p}-${i}`} className="inline-flex items-center gap-1.5 rounded-md border border-edge-2 bg-surface-1 px-2 py-1 text-sm">
              {p}
              <button type="button" aria-label={`Remove ${p}`} onClick={() => ctl.update((c) => ({ ...c, opsPhones: c.opsPhones.filter((_, j) => j !== i) }))} className="text-content-muted hover:text-danger-ink">
                <X className="h-3.5 w-3.5" />
              </button>
            </span>
          ))}
        </div>
        <div className="flex max-w-sm gap-2">
          <Input value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} placeholder="0712345678" inputMode="tel" aria-label="Add an ops phone number" />
          <Button onClick={add} disabled={!value.trim() || phones.length >= 5}>
            <Plus className="h-3.5 w-3.5" /> Add
          </Button>
        </div>
        <p className="text-xs text-content-muted">Up to 5 Tanzanian mobile numbers. They share the hourly ops limit.</p>
      </PanelBody>
    </Panel>
  );
}

function VendorOverrides({ ctl }: { ctl: SmsControl }) {
  const { vendors } = useVendors();
  const [pick, setPick] = useState("");
  const overrides = ctl.draft!.vendorOverrides;
  const nameOf = useMemo(() => new Map(vendors.map((v) => [v.id, v.name] as const)), [vendors]);
  const ids = Object.keys(overrides);
  const setOv = (id: string, patch: { mute?: boolean; phone?: string }) =>
    ctl.update((c) => ({ ...c, vendorOverrides: { ...c.vendorOverrides, [id]: { ...c.vendorOverrides[id], ...patch } } }));

  return (
    <Panel>
      <PanelHeader title="Per-vendor exceptions" description="Mute one vendor's SMS (ops still gets the reply link for their orders) or send theirs to a different phone, such as a manager's." />
      <PanelBody className="space-y-3">
        {ids.length === 0 && <p className="text-sm text-content-muted">No exceptions. Every vendor with a phone is texted at their own number.</p>}
        {ids.map((id) => (
          <div key={id} className="flex flex-wrap items-center gap-3 rounded-lg border border-edge-2 p-2.5">
            <span className="min-w-[8rem] flex-1 text-sm font-medium text-content">{nameOf.get(id) || id}</span>
            <label className="flex items-center gap-2 text-xs text-content-secondary">
              <Switch checked={overrides[id].mute === true} onChange={(v) => setOv(id, { mute: v })} label="Mute" /> Mute
            </label>
            <Input className="w-40" value={overrides[id].phone ?? ""} onChange={(e) => setOv(id, { phone: e.target.value })} placeholder="Send to another phone" inputMode="tel" aria-label="Alternate phone" />
            <button type="button" aria-label="Remove exception" className="text-content-muted hover:text-danger-ink" onClick={() => ctl.update((c) => ({ ...c, vendorOverrides: Object.fromEntries(Object.entries(c.vendorOverrides).filter(([k]) => k !== id)) }))}>
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
        <div className="flex max-w-md gap-2">
          <Select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Pick a vendor">
            <option value="">Add an exception for…</option>
            {vendors.filter((v) => !overrides[v.id]).map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </Select>
          <Button disabled={!pick} onClick={() => { setOv(pick, { mute: false }); setPick(""); }}>
            <Plus className="h-3.5 w-3.5" /> Add
          </Button>
        </div>
      </PanelBody>
    </Panel>
  );
}

export function RoutingTab({ ctl, onEdit }: { ctl: SmsControl; onEdit: (id: string) => void }) {
  const catalog = ctl.state!.catalog;
  const events = useMemo(() => {
    const present = [...new Set(catalog.map((e) => e.event))];
    const rank = (ev: string) => (EVENT_ORDER.includes(ev) ? EVENT_ORDER.indexOf(ev) : EVENT_ORDER.length);
    return present.sort((a, b) => rank(a) - rank(b));
  }, [catalog]);

  return (
    <div className="space-y-4">
      <Panel>
        <PanelHeader title="Who gets an SMS, and when" description="Each switch is one message. Turn a recipient off for any event; click a label to change the wording." />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[44rem] text-left text-sm">
            <thead>
              <tr className="border-b border-edge-2 text-xs uppercase tracking-wide text-content-muted">
                <th className="px-4 py-2 font-medium">Event</th>
                {ROLES.map((r) => (
                  <th key={r} className="px-3 py-2 font-medium">
                    {ROLE_NAME[r]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-edge-1">
              {events.map((ev) => {
                const rows = catalog.filter((e) => e.event === ev);
                const inert = rows.every((e) => !e.wired);
                return (
                  <tr key={ev} className="align-top">
                    <td className="px-4 py-3">
                      <p className="font-medium text-content">{EVENT_LABEL[ev] || ev}</p>
                      <p className="mt-0.5 max-w-[16rem] text-xs text-content-muted">{rows[0].trigger}</p>
                      {inert && <Badge tone="neutral" className="mt-1">Inactive until rider dispatch launches</Badge>}
                    </td>
                    {ROLES.map((r) => (
                      <td key={r} className="px-3 py-3">
                        <Cell entries={rows.filter((e) => e.role === r)} ctl={ctl} onEdit={onEdit} />
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="border-t border-edge-2 px-4 py-2.5 text-xs text-content-muted">
          Messages marked off by default (ready, on the way, delivered, cancelled) were never sent before: they only start when you switch them on. The vendor-link
          messages follow the "vendor links" switch in Settings.
          {!ctl.state!.linksEnabled && " Vendor links are currently off."}
        </p>
      </Panel>
      <div className="grid gap-4 lg:grid-cols-2">
        <OpsPhones ctl={ctl} />
        <VendorOverrides ctl={ctl} />
      </div>
    </div>
  );
}
