import { Link } from "react-router-dom";
import { Badge, Field, Input, Panel, PanelBody, PanelHeader, Switch } from "../../../../components/admin/ui";
import type { SmsConfigData } from "../../../../services/workerApi";
import type { SmsControl } from "./useSmsControl";

const asInt = (v: string, fallback: number) => (v.trim() === "" ? fallback : Math.round(Number(v)) || 0);

function NumberField({ label, hint, value, onChange, min = 1, max }: { label: string; hint?: string; value: number; onChange: (n: number) => void; min?: number; max: number }) {
  return (
    <Field label={label} hint={hint}>
      <Input type="number" min={min} max={max} value={value} onChange={(e) => onChange(asInt(e.target.value, min))} className="max-w-[8rem]" />
    </Field>
  );
}

export function TimingTab({ ctl }: { ctl: SmsControl }) {
  const cfg = ctl.draft!;
  const { timeouts } = ctl.state!;
  const set = (patch: Partial<SmsConfigData>) => ctl.update((c) => ({ ...c, ...patch }));
  const extra = cfg.extraReminders;
  const setExtra = (i: number, raw: string) => {
    const next = [...extra];
    if (raw.trim() === "") next.splice(i, 1);
    else next[i] = asInt(raw, 1);
    set({ extraReminders: next.filter((n) => n > 0) });
  };

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Panel className="lg:col-span-2">
        <PanelHeader title="Safety switches" description="For emergencies and testing. They apply to every SMS at once." />
        <PanelBody className="space-y-4">
          <label className="flex items-start gap-3">
            <Switch checked={cfg.paused} onChange={(v) => set({ paused: v })} label="Pause all SMS" />
            <span>
              <span className="block text-sm font-medium text-content">Pause all SMS</span>
              <span className="block text-xs text-content-muted">Nothing is sent. Each message is still logged on its order as "paused", so you can see who wasn't told. Messages missed while paused aren't re-sent later.</span>
            </span>
          </label>
          <label className="flex items-start gap-3">
            <Switch checked={cfg.dryRun} onChange={(v) => set({ dryRun: v })} label="Dry run" />
            <span>
              <span className="block text-sm font-medium text-content">Dry run</span>
              <span className="block text-xs text-content-muted">Works like normal but sends nothing; the text that would have gone out is stored in each order's SMS log. Handy after rewording templates.</span>
            </span>
          </label>
        </PanelBody>
      </Panel>

      <Panel>
        <PanelHeader title="Chasing the vendor" description="How long a vendor has to answer before each step." />
        <PanelBody className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-sm text-content-secondary">
            <Badge>Reminder at {timeouts.remindMin} min</Badge>
            <Badge>Ops alerted at {timeouts.alertOpsMin} min</Badge>
            <Badge>Expires at {timeouts.expireMin} min</Badge>
            <Link to="/admin/settings" className="text-xs text-accent-ink hover:underline">Change these in Settings</Link>
          </div>
          <div>
            <p className="mb-2 text-sm font-medium text-content">Extra reminders</p>
            <p className="mb-2 text-xs text-content-muted">More "please answer" SMS to the vendor, in minutes after the order, between the first reminder ({timeouts.remindMin}) and expiry ({timeouts.expireMin}). Leave blank for none.</p>
            <div className="flex gap-2">
              {[0, 1].map((i) => (
                <Input key={i} type="number" min={timeouts.remindMin + 1} max={timeouts.expireMin - 1} value={extra[i] ?? ""} onChange={(e) => setExtra(i, e.target.value)} placeholder={i === 0 ? "e.g. 5" : "e.g. 8"} className="w-24" aria-label={`Extra reminder ${i + 1} (minutes)`} disabled={i === 1 && extra.length === 0} />
              ))}
            </div>
          </div>
        </PanelBody>
      </Panel>

      <Panel>
        <PanelHeader title="Hourly limits" description="The most SMS one phone can get per hour (a flood brake)." />
        <PanelBody className="grid grid-cols-2 gap-4">
          <NumberField label="Customer" value={cfg.caps.customer} max={500} onChange={(n) => set({ caps: { ...cfg.caps, customer: n } })} />
          <NumberField label="Vendor" value={cfg.caps.vendor} max={500} onChange={(n) => set({ caps: { ...cfg.caps, vendor: n } })} />
          <NumberField label="Ops (all ops numbers together)" value={cfg.caps.admin} max={500} onChange={(n) => set({ caps: { ...cfg.caps, admin: n } })} />
          <NumberField label="Rider" value={cfg.caps.rider} max={500} onChange={(n) => set({ caps: { ...cfg.caps, rider: n } })} />
        </PanelBody>
      </Panel>

      <Panel className="lg:col-span-2">
        <PanelHeader title="Other limits" />
        <PanelBody className="grid gap-4 sm:grid-cols-3">
          <NumberField label="New-order SMS window (min)" hint="An order older than this can't trigger its new-order SMS (stops replays)." value={cfg.limits.placedMaxAgeMin} max={120} onChange={(n) => set({ limits: { ...cfg.limits, placedMaxAgeMin: n } })} />
          <NumberField label="Handover code: max sends per order" value={cfg.limits.deliveryCodeMax} max={10} onChange={(n) => set({ limits: { ...cfg.limits, deliveryCodeMax: n } })} />
          <NumberField label="Handover code: minutes between sends" value={cfg.limits.deliveryCodeGapMin} max={60} onChange={(n) => set({ limits: { ...cfg.limits, deliveryCodeGapMin: n } })} />
        </PanelBody>
      </Panel>
    </div>
  );
}
