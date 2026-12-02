import { useCallback, useEffect, useMemo, useState } from "react";
import { adminSmsConfig, adminSmsSave, type SmsCatalogEntry, type SmsConfigData, type SmsControlState } from "../../../../services/workerApi";
import { notify } from "../../../../components/admin/ui";

/**
 * Loads the SMS control settings once and keeps an editable draft. Every tab
 * edits the same draft; one Save bar commits it (the Worker validates it all
 * and records an audit entry plus a history snapshot).
 */
export function useSmsControl() {
  const [state, setState] = useState<SmsControlState | null>(null);
  const [draft, setDraft] = useState<SmsConfigData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const s = await adminSmsConfig();
      setState(s);
      setDraft(s.config);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load the SMS settings.");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const dirty = useMemo(() => Boolean(state && draft && JSON.stringify(state.config) !== JSON.stringify(draft)), [state, draft]);

  const save = useCallback(async (): Promise<boolean> => {
    if (!draft) return false;
    setSaving(true);
    try {
      const r = await adminSmsSave(draft);
      setState((s) => (s ? { ...s, config: r.config } : s));
      setDraft(r.config);
      notify.success("SMS settings saved", "Live within about 30 seconds.");
      return true;
    } catch (e) {
      notify.error("Couldn't save", e);
      return false;
    } finally {
      setSaving(false);
    }
  }, [draft]);

  const discard = useCallback(() => state && setDraft(state.config), [state]);

  const update = useCallback((fn: (c: SmsConfigData) => SmsConfigData) => setDraft((d) => (d ? fn(d) : d)), []);

  const catalogById = useMemo(() => new Map((state?.catalog ?? []).map((e) => [e.id, e] as const)), [state]);

  return { state, draft, error, saving, dirty, save, discard, update, reload: load, catalogById };
}

export type SmsControl = ReturnType<typeof useSmsControl>;

export const isOn = (cfg: SmsConfigData, e: SmsCatalogEntry) => cfg.routes[e.id] ?? e.defaultEnabled;

export const EVENT_LABEL: Record<string, string> = {
  placed: "New order placed",
  vendor_remind: "Vendor reminder",
  ops_alert: "Vendor not answering",
  vendor_sms_failed: "Vendor SMS not delivered",
  accepted: "Vendor accepted",
  declined: "Vendor declined",
  expired: "Order expired",
  ready: "Order ready",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
  delivery_code: "Handover code",
  low_balance: "SMS balance low",
  rider_job_available: "Job available (riders)",
  rider_assigned: "Order assigned (rider)",
  rider_approved: "Rider approved",
  rider_rejected: "Rider not approved",
  rider_resubmit: "Rider asked to resubmit",
};

export const ROLE_NAME: Record<string, string> = { customer: "Customer", vendor: "Vendor", ops: "Ops", rider: "Rider" };
