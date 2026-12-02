import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Ban, Check, Eye, MessageSquareWarning, RotateCcw, X } from "lucide-react";
import { Badge, Button, DetailList, Sheet, Textarea, dateTime, notify, timeAgo, useConfirm, type Tone } from "../../../../components/admin/ui";
import { adminReviewRider, adminRiderDocuments, type RiderDocuments, type RiderReviewAction, type RiderReviewEvent } from "../../../../services/workerApi";
import { useAdminSession } from "../../../../components/my-components/adminSession";
import { can } from "../../../../lib/adminRole";
import { Lightbox } from "./Lightbox";
import { STATUS, type RiderRow } from "./status";

const ACTION_LABEL: Record<string, string> = {
  submitted: "Submitted application",
  resubmitted: "Resubmitted documents",
  approve: "Approved",
  reject: "Rejected",
  needs_resubmission: "Asked to resubmit",
  suspend: "Suspended",
  unsuspend: "Suspension lifted",
};

/** Which review actions make sense for a rider in this state, and which need a note. */
function actionsFor(r: RiderRow): { action: RiderReviewAction; label: string; icon: typeof Check; variant: "primary" | "success" | "danger" | "secondary"; note: boolean; confirm?: string }[] {
  const s = r.verificationStatus || "draft";
  const out: ReturnType<typeof actionsFor> = [];
  if (["submitted", "needs_resubmission", "rejected"].includes(s)) out.push({ action: "approve", label: "Approve", icon: Check, variant: "success", note: false });
  if (["submitted", "approved"].includes(s)) out.push({ action: "needs_resubmission", label: "Ask for changes", icon: MessageSquareWarning, variant: "secondary", note: true });
  if (["submitted", "needs_resubmission"].includes(s)) out.push({ action: "reject", label: "Reject", icon: X, variant: "danger", note: true, confirm: "They're told their application wasn't approved." });
  if (r.isSuspended) out.push({ action: "unsuspend", label: "Lift suspension", icon: RotateCcw, variant: "secondary", note: false });
  else out.push({ action: "suspend", label: "Suspend", icon: Ban, variant: "danger", note: true, confirm: "They go offline and can't take jobs until you lift it." });
  return out;
}

export function RiderSheet({ rider, onClose, onChanged }: { rider: RiderRow; onClose: () => void; onChanged: () => void }) {
  const confirm = useConfirm();
  const { role } = useAdminSession();
  const [data, setData] = useState<{ documents: RiderDocuments | null; history: RiderReviewEvent[]; reviewNotes: string | null; suspensionReason: string | null } | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [view, setView] = useState<number | null>(null);

  const load = useCallback(async (reveal = false) => {
    try {
      setData(await adminRiderDocuments(rider.uid, reveal));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [rider.uid]);
  useEffect(() => {
    load();
  }, [load]);

  const st = STATUS[rider.verificationStatus || "draft"] || { label: rider.verificationStatus || "—", tone: "neutral" as Tone };
  const docs = data?.documents ?? null;
  const images = docs?.images ?? [];
  const nidaHidden = docs?.nidaNumber?.startsWith("••••") ?? false;

  const act = async (a: ReturnType<typeof actionsFor>[number]) => {
    if (a.note && note.trim().length < 3) return notify.info("Add a short note first", "The rider is told why, by SMS and notification.");
    if (a.confirm && !(await confirm({ title: `${a.label} ${rider.fullName || "this rider"}?`, description: a.confirm, confirmLabel: a.label, tone: "danger" }))) return;
    setBusy(a.action);
    try {
      const r = await adminReviewRider(rider.uid, a.action, note.trim());
      const told = [r.told.sms && "SMS", r.told.push && "notification"].filter(Boolean).join(" and ");
      notify.success(`${a.label}: done`, told ? `The rider was told by ${told}.` : undefined);
      setNote("");
      onChanged();
      await load();
    } catch (e) {
      notify.error("Couldn't do that", e);
    } finally {
      setBusy(null);
    }
  };

  const available = can(role, "riders") ? actionsFor(rider) : [];
  const needsNote = available.some((a) => a.note);

  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={
        <span className="flex flex-wrap items-center gap-2">
          {rider.fullName || "Rider"}
          <Badge tone={st.tone}>{st.label}</Badge>
          {rider.isSuspended && <Badge tone="danger">Suspended</Badge>}
        </span>
      }
      description={`uid ${rider.uid}`}
      width="max-w-2xl"
    >
      <div className="space-y-5">
        <DetailList
          items={[
            { label: "Phone", value: rider.phoneNumber || "—" },
            { label: "Vehicle", value: docs?.vehicleType || rider.vehicleType || "—" },
            { label: "Plate", value: docs?.plateNumber || "—" },
            {
              label: "NIDA number",
              value: docs?.nidaNumber ? (
                <span className="inline-flex items-center gap-2">
                  <span className="font-mono">{docs.nidaNumber}</span>
                  {nidaHidden && can(role, "reveal") && (
                    <button type="button" onClick={() => load(true)} className="inline-flex items-center gap-1 text-xs text-accent-ink hover:underline" title="Showing it is recorded in the audit log">
                      <Eye className="h-3.5 w-3.5" /> Show
                    </button>
                  )}
                </span>
              ) : "—",
            },
            { label: "Submitted", value: rider.submittedAt ? `${dateTime(rider.submittedAt)} (${timeAgo(rider.submittedAt)})` : "—" },
            { label: "Resubmissions", value: docs ? String(docs.resubmissionCount) : "—" },
            { label: "Joined", value: dateTime(rider.createdAt) },
          ]}
        />
        {error && <p className="text-sm text-danger-ink">Couldn't load the documents: {error}</p>}

        <section>
          <h4 className="mb-2 text-xs font-medium text-content-muted">Documents</h4>
          {data === undefined && !error && <p className="text-sm text-content-muted">Loading…</p>}
          {data && !docs && <p className="text-sm text-content-muted">No documents submitted yet.</p>}
          {docs && images.length === 0 && <p className="text-sm text-content-muted">Documents are on file but no photos could be shown.</p>}
          {images.length > 0 && (
            <>
              <div className="grid grid-cols-3 gap-2">
                {images.map((im, i) => (
                  <button key={im.key} type="button" onClick={() => setView(i)} className="group overflow-hidden rounded-lg border border-edge-2 bg-surface-1 text-left hover:border-sosika-cyan/50">
                    <img src={im.url} alt={im.label} loading="lazy" referrerPolicy="no-referrer" className="aspect-[4/3] w-full object-cover" />
                    <span className="block px-2 py-1 text-xs text-content-secondary group-hover:text-content">{im.label}</span>
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-xs text-content-muted">Click a photo to enlarge; use the arrows to compare the selfie with the ID.</p>
            </>
          )}
        </section>

        {(data?.suspensionReason && rider.isSuspended) && <p className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-sm text-danger-ink">Suspended: {data.suspensionReason}</p>}
        {(data?.reviewNotes && !rider.isSuspended) && <p className="rounded-lg border border-edge-2 bg-surface-1 px-3 py-2 text-sm text-content-secondary">Last note to the rider: {data.reviewNotes}</p>}

        {rider.verificationStatus === "draft" ? (
          <p className="text-sm text-content-muted">This rider is still signing up ({rider.onboardingStep || "—"}, {rider.profileCompletionPercent ?? 0}%). You can review them once they submit.</p>
        ) : null}

        {available.length > 0 && (
        <section className="space-y-2.5 border-t border-edge-2 pt-4">
          <h4 className="text-xs font-medium text-content-muted">Decision</h4>
          {needsNote && (
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500} placeholder="Note to the rider (required to reject, ask for changes or suspend). They get it by SMS, e.g. ‘Picha ya NIDA haisomeki’." aria-label="Note to the rider" />
          )}
          <div className="flex flex-wrap gap-2">
            {available.map((a) => (
              <Button key={a.action} variant={a.variant} onClick={() => act(a)} loading={busy === a.action} disabled={Boolean(busy)}>
                <a.icon className="h-3.5 w-3.5" /> {a.label}
              </Button>
            ))}
          </div>
          <p className="text-xs text-content-muted">
            Approving, rejecting and asking for changes text the rider (edit the wording in <Link to="/admin/sms" className="text-accent-ink hover:underline">SMS → Messages</Link>). Every decision is in the Audit log.
          </p>
        </section>
        )}

        <section>
          <h4 className="mb-2 text-xs font-medium text-content-muted">History</h4>
          {data && data.history.length === 0 && <p className="text-sm text-content-muted">Nothing yet.</p>}
          <ol className="space-y-2">
            {(data?.history ?? []).map((h) => (
              <li key={h.id} className="rounded-lg border border-edge-2 px-3 py-2 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-content">{ACTION_LABEL[h.action] || h.action}</span>
                  <span className="text-xs text-content-muted">{dateTime(h.at)}{h.by === "admin" ? " · admin" : h.by === "rider" ? " · rider" : ""}</span>
                </div>
                {h.note && <p className="mt-0.5 text-content-secondary">{h.note}</p>}
              </li>
            ))}
          </ol>
        </section>
      </div>
      {view !== null && <Lightbox images={images} index={view} onIndex={setView} onClose={() => setView(null)} />}
    </Sheet>
  );
}
