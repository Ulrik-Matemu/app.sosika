import { useEffect, useState } from "react";
import { Button, Field, Input, PageHeader, Panel, PanelBody, PanelHeader, Switch, notify, useConfirm } from "../../../components/admin/ui";
import { useOrderFlowSettings } from "../../../components/admin/data/settings";
import { adminUpdateSettings } from "../../../services/workerApi";

export default function SettingsSection() {
  const s = useOrderFlowSettings();
  const confirm = useConfirm();
  const [t, setT] = useState(s.timeouts);
  const [min, setMin] = useState(String(s.smsBalanceMin));
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    if (s.loaded) {
      setT(s.timeouts);
      setMin(String(s.smsBalanceMin));
    }
  }, [s.loaded, s.timeouts, s.smsBalanceMin]);

  const toggleLinks = async (on: boolean) => {
    const ok = await confirm({
      title: on ? "Switch vendor links on?" : "Switch vendor links off?",
      description: on
        ? "Every vendor with a phone gets an SMS with a one-tap link for each new order. Unanswered orders are chased and expire automatically."
        : "New orders go back to the old flow: no vendor links, no reminders, no automatic expiry. Orders already being chased are left alone.",
      confirmLabel: on ? "Switch on" : "Switch off",
      tone: on ? "primary" : "danger",
    });
    if (!ok) return;
    setSaving("links");
    try {
      await adminUpdateSettings({ vendorLinksEnabled: on });
      notify.success(on ? "Vendor links are on" : "Vendor links are off");
    } catch (e) {
      notify.error("Couldn't save", e);
    } finally {
      setSaving(null);
    }
  };

  const valid = t.remindMin >= 1 && t.remindMin < t.alertOpsMin && t.alertOpsMin < t.expireMin && t.expireMin <= 120;

  const saveTimeouts = async () => {
    setSaving("timeouts");
    try {
      await adminUpdateSettings({ orderTimeouts: t });
      notify.success("Timings saved", "They apply to the next minute's sweep.");
    } catch (e) {
      notify.error("Couldn't save", e);
    } finally {
      setSaving(null);
    }
  };

  const saveAlerts = async () => {
    setSaving("alerts");
    try {
      await adminUpdateSettings({ smsBalanceMin: Math.round(Number(min)) });
      notify.success("Alert threshold saved");
    } catch (e) {
      notify.error("Couldn't save", e);
    } finally {
      setSaving(null);
    }
  };

  const num = (k: keyof typeof t) => (
    <Input type="number" min={1} max={120} value={t[k]} onChange={(e) => setT({ ...t, [k]: Math.round(Number(e.target.value) || 0) })} className="w-24" />
  );

  return (
    <>
      <PageHeader title="Settings" description="Order-flow switches and timings. Every change is recorded in Health → Admin activity." />
      <div className="grid max-w-3xl gap-4">
        <Panel>
          <PanelHeader
            title="Vendor order links"
            description="SMS every vendor a one-tap link to accept or decline, then remind them, alert ops, and expire unanswered orders."
            actions={<Switch checked={s.linksEnabled} disabled={!s.loaded || saving === "links"} onChange={toggleLinks} label="Vendor links" />}
          />
        </Panel>

        <Panel>
          <PanelHeader title="Chasing unanswered orders" description="Minutes after an order is placed. Each step must come after the one before." />
          <PanelBody className="space-y-4">
            <div className="flex flex-wrap gap-4">
              <Field label="Remind the vendor">{num("remindMin")}</Field>
              <Field label="Alert ops">{num("alertOpsMin")}</Field>
              <Field label="Expire the order">{num("expireMin")}</Field>
            </div>
            {!valid && <p className="text-xs text-danger-ink">Reminder must come before the ops alert, and the alert before expiry (max 120 min).</p>}
            <Button variant="primary" disabled={!valid || !s.loaded} loading={saving === "timeouts"} onClick={saveTimeouts}>
              Save timings
            </Button>
          </PanelBody>
        </Panel>

        <Panel>
          <PanelHeader title="Alerts" description="Ops gets one SMS a day when SendAfrica credits drop below this." />
          <PanelBody className="flex flex-wrap items-end gap-3">
            <Field label="Low SMS balance (credits)">
              <Input type="number" min={0} value={min} onChange={(e) => setMin(e.target.value)} className="w-32" />
            </Field>
            <Button variant="primary" disabled={!s.loaded || !(Number(min) >= 0)} loading={saving === "alerts"} onClick={saveAlerts}>
              Save
            </Button>
          </PanelBody>
        </Panel>
      </div>
    </>
  );
}
