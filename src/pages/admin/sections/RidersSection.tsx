import { useEffect, useState } from "react";
import { collection, doc, getDoc, getDocs, limit, query } from "firebase/firestore";
import { db } from "../../../firebase";
import { Badge, DataTable, DetailList, EmptyState, PageHeader, Panel, Sheet, dateTime, toDate, type Column, type Tone } from "../../../components/admin/ui";

interface RiderRow {
  uid: string;
  fullName?: string;
  phoneNumber?: string;
  verificationStatus?: string;
  onboardingStep?: string;
  profileCompletionPercent?: number;
  isSuspended?: boolean;
  availabilityState?: string;
  createdAt?: unknown;
}

const STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "Signing up", tone: "neutral" },
  submitted: { label: "Waiting for review", tone: "warning" },
  needs_resubmission: { label: "Asked to resubmit", tone: "warning" },
  approved: { label: "Approved", tone: "success" },
  rejected: { label: "Rejected", tone: "danger" },
};

function RiderSheet({ rider, onClose }: { rider: RiderRow; onClose: () => void }) {
  const [docs, setDocs] = useState<Record<string, unknown> | null | undefined>(undefined);
  useEffect(() => {
    getDoc(doc(db, "rider_documents", rider.uid))
      .then((s) => setDocs(s.exists() ? s.data() : null))
      .catch(() => setDocs(null));
  }, [rider.uid]);
  const st = STATUS[String(rider.verificationStatus)] || { label: String(rider.verificationStatus || "—"), tone: "neutral" as Tone };
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} title={rider.fullName || "Rider"} description={`uid ${rider.uid}`}>
      <div className="space-y-5">
        <DetailList
          items={[
            { label: "Status", value: <Badge tone={st.tone}>{st.label}</Badge> },
            { label: "Phone", value: rider.phoneNumber || "—" },
            { label: "Sign-up step", value: `${rider.onboardingStep || "—"} (${rider.profileCompletionPercent ?? 0}%)` },
            { label: "Suspended", value: rider.isSuspended ? "Yes" : "No" },
            { label: "Availability", value: rider.availabilityState || "—" },
            { label: "Joined", value: dateTime(rider.createdAt) },
          ]}
        />
        <section>
          <h4 className="mb-2 text-xs font-medium text-content-muted">Documents</h4>
          {docs === undefined ? (
            <p className="text-sm text-content-muted">Loading…</p>
          ) : docs === null ? (
            <p className="text-sm text-content-muted">No documents submitted.</p>
          ) : (
            <DetailList
              items={[
                { label: "Vehicle", value: String(docs.vehicleType || "—") },
                { label: "Plate", value: String(docs.plateNumber || "—") },
                { label: "NIDA number", value: docs.nidaNumber ? `···${String(docs.nidaNumber).slice(-4)}` : "—" },
                { label: "Photos", value: ["nidaImage", "licenseImage", "selfieImage"].filter((k) => docs[k]).length + " of 3 uploaded" },
                { label: "Last submitted", value: dateTime(docs.lastSubmittedAt) },
              ]}
            />
          )}
          <p className="mt-2 text-xs text-content-muted">Approving riders and reviewing their ID photos arrives with the rider launch (roadmap M9).</p>
        </section>
      </div>
    </Sheet>
  );
}

export default function RidersSection() {
  const [riders, setRiders] = useState<RiderRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<RiderRow | null>(null);

  useEffect(() => {
    getDocs(query(collection(db, "riders"), limit(500)))
      .then((s) => setRiders(s.docs.map((d) => ({ uid: d.id, ...(d.data() as Omit<RiderRow, "uid">) }))))
      .catch((e) => console.warn("[admin] riders failed:", e))
      .finally(() => setLoading(false));
  }, []);

  const columns: Column<RiderRow>[] = [
    { key: "name", header: "Rider", cell: (r) => <span className="text-content">{r.fullName || "—"}</span>, sortValue: (r) => String(r.fullName || "") },
    { key: "phone", header: "Phone", cell: (r) => <span className="font-mono text-[13px]">{r.phoneNumber || "—"}</span>, hideOnMobile: true },
    {
      key: "status",
      header: "Status",
      cell: (r) => {
        const st = STATUS[String(r.verificationStatus)];
        return <Badge tone={st?.tone || "neutral"}>{st?.label || r.verificationStatus || "—"}</Badge>;
      },
      sortValue: (r) => String(r.verificationStatus || ""),
    },
    { key: "joined", header: "Joined", cell: (r) => dateTime(r.createdAt), sortValue: (r) => toDate(r.createdAt)?.getTime() ?? 0 },
  ];

  return (
    <>
      <PageHeader title="Riders" description="Rider sign-ups. Riders haven't launched yet, so this is read-only for now." />
      <Panel>
        <DataTable
          rows={riders}
          columns={columns}
          rowKey={(r) => r.uid}
          loading={loading}
          onRowClick={setSelected}
          initialSort={{ key: "joined", dir: "desc" }}
          empty={<EmptyState title="No riders yet" description="Sign-ups from the rider app will appear here once it launches." />}
        />
      </Panel>
      {selected && <RiderSheet key={selected.uid} rider={selected} onClose={() => setSelected(null)} />}
    </>
  );
}
