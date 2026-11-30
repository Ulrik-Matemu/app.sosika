import { notify } from "./ui";
import { useState, useEffect } from "react";
import { db } from "../../firebase";
import {
  collection,
  getDocs,
  writeBatch,
  doc,
  updateDoc,
  query
} from "firebase/firestore";
import { Camera, RefreshCw, ExternalLink, ShieldCheck } from "lucide-react";
import { notifyPhotoApproved } from "../../services/workerApi";

export default function PhotoModerationConsole() {
  const [submissions, setSubmissions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [processingId, setProcessingId] = useState<string | null>(null);

  const fetchSubmissions = async () => {
    setLoading(true);
    try {
      const q = query(collection(db, "food_photo_submissions"));
      const snap = await getDocs(q);
      const list: any[] = [];
      snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
      list.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
      setSubmissions(list);
    } catch (err) {
      console.error("Error fetching photo submissions:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchSubmissions();
  }, []);

  const handleApprove = async (sub: any, setAsOfficialImage: boolean) => {
    setProcessingId(sub.id);
    try {
      const batch = writeBatch(db);

      // 1. Update submission status.
      const subRef = doc(db, "food_photo_submissions", sub.id);
      batch.update(subRef, { status: "approved", approvedAt: new Date() });

      // 2. Optionally update menu item official photo
      if (setAsOfficialImage && sub.menuItemId) {
        const itemRef = doc(db, "menuItems", sub.menuItemId);
        batch.update(itemRef, { image_url: sub.imageUrl, is_available: true });
      }

      await batch.commit();

      // 3. Tell the Worker to credit the customer's wallet. This replaced
      // the onFoodPhotoApproved Firestore trigger — the Worker re-reads the
      // submission and re-validates status/amount itself (see
      // workers/src/routes/wallet.ts), so this call only needs to say
      // "look at this one now". Unlike the old trigger, this isn't
      // automatic: if it fails after the Firestore write above already
      // succeeded, the photo is approved but the reward isn't credited yet,
      // so surface that distinctly rather than a generic success toast.
      try {
        await notifyPhotoApproved(sub.id);
        notify.success("Approved! The customer's wallet has been credited.");
      } catch (creditErr) {
        console.error("Wallet credit RPC failed after approval:", creditErr);
        notify.info("Approved, but the wallet credit failed", "The nightly reconciliation job will credit it within 24 hours.");
      }
      fetchSubmissions();
    } catch (err) {
      console.error("Approval error:", err);
      notify.error("Failed to approve photo submission.");
    } finally {
      setProcessingId(null);
    }
  };

  const handleReject = async (subId: string) => {
    setProcessingId(subId);
    try {
      await updateDoc(doc(db, "food_photo_submissions", subId), { status: "rejected" });
      fetchSubmissions();
    } catch (err) {
      console.error("Rejection error:", err);
      notify.error("Failed to reject submission.");
    } finally {
      setProcessingId(null);
    }
  };

  const pendingSubmissions = submissions.filter((s) => s.status === "pending");
  const pastSubmissions = submissions.filter((s) => s.status !== "pending");

  return (
    <div className="space-y-6 font-sans">
      {/* Header Bar */}
      <div className="flex items-center justify-between bg-surface-1 border border-edge-2 rounded-xl p-5">
        <div>
          <h2 className="text-lg font-semibold text-content flex items-center gap-2">
            <Camera size={20} className="text-accent-ink" />
            <span>Food Photo Rewards Moderation</span>
          </h2>
          <p className="text-xs text-content-tertiary mt-0.5">
            Approve customer meal photos to credit TZS 1,000 Sosika Cash and update official menu images
          </p>
        </div>

        <button
          onClick={fetchSubmissions}
          className="flex items-center gap-1.5 bg-surface-2 hover:bg-surface-3 border border-edge-2 text-xs px-3.5 py-2 rounded-lg text-content-secondary transition-all cursor-pointer font-bold"
        >
          <RefreshCw size={14} />
          <span>Refresh Submissions</span>
        </button>
      </div>

      {/* Pending Submissions Grid */}
      {loading ? (
        <div className="p-12 text-center text-content-tertiary space-y-3">
          <RefreshCw size={24} className="animate-spin text-accent-ink mx-auto" />
          <p className="text-xs font-mono">Loading pending photo submissions...</p>
        </div>
      ) : pendingSubmissions.length === 0 ? (
        <div className="bg-surface-1 border border-edge-2 p-12 rounded-xl text-center space-y-2">
          <ShieldCheck size={32} className="text-emerald-ink mx-auto" />
          <h3 className="text-sm font-bold text-content">All Clear!</h3>
          <p className="text-xs text-content-tertiary max-w-xs mx-auto">
            No pending food photo submissions waiting for moderation.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <h3 className="text-xs font-bold text-content-tertiary uppercase tracking-wider flex items-center gap-2">
            <span>Pending Submissions</span>
            <span className="bg-sosika-cyan/20 text-accent-ink text-[11px] px-2 py-0.5 rounded-full font-mono font-bold">
              {pendingSubmissions.length}
            </span>
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {pendingSubmissions.map((sub) => (
              <div
                key={sub.id}
                className="bg-surface-1 border border-edge-2 hover:border-edge-3 rounded-xl p-5 space-y-4 transition-all"
              >
                <div className="flex gap-4">
                  <a href={sub.imageUrl} target="_blank" rel="noreferrer" className="shrink-0 relative group">
                    <img
                      src={sub.imageUrl}
                      alt={sub.menuItemName}
                      className="w-24 h-24 object-cover rounded-xl border border-edge-3 group-hover:opacity-80 transition-opacity"
                    />
                    <div className="absolute inset-0 bg-surface-2 opacity-0 group-hover:opacity-100 flex items-center justify-center rounded-xl transition-opacity">
                      <ExternalLink size={16} className="text-content" />
                    </div>
                  </a>

                  <div className="space-y-1 text-xs min-w-0">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-ink block">
                      Reward: TZS 1,000
                    </span>
                    <h4 className="font-semibold text-sm text-content truncate">{sub.menuItemName}</h4>
                    <p className="text-content-tertiary">
                      Vendor: <strong className="text-content-secondary">{sub.vendorName}</strong>
                    </p>
                    <p className="text-content-tertiary">
                      Customer Phone: <span className="font-mono text-accent-ink font-bold">{sub.phone}</span>
                    </p>
                    <p className="text-content-muted font-mono text-[11px]">Order #{sub.orderId?.slice(-6)}</p>
                  </div>
                </div>

                {/* Moderation Actions */}
                <div className="pt-3 border-t border-edge-2 flex items-center justify-between gap-2 text-xs">
                  <button
                    onClick={() => handleApprove(sub, true)}
                    disabled={processingId === sub.id}
                    className="flex-1 bg-emerald-500 hover:bg-emerald-400 text-on-accent font-semibold py-2.5 rounded-lg transition-all cursor-pointer disabled:opacity-40"
                  >
                    Approve + Set Photo (+1,000)
                  </button>

                  <button
                    onClick={() => handleApprove(sub, false)}
                    disabled={processingId === sub.id}
                    className="flex-1 bg-sosika-cyan hover:brightness-95 text-on-accent font-semibold py-2.5 rounded-lg transition-all cursor-pointer disabled:opacity-40"
                  >
                    Approve Only (+1,000)
                  </button>

                  <button
                    onClick={() => handleReject(sub.id)}
                    disabled={processingId === sub.id}
                    className="bg-red-500/10 hover:bg-red-500/20 text-danger-ink border border-red-500/20 font-bold px-3 py-2.5 rounded-lg transition-all cursor-pointer disabled:opacity-40"
                  >
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Past Moderated History */}
      {pastSubmissions.length > 0 && (
        <div className="pt-6 border-t border-edge-2 space-y-3">
          <h3 className="text-xs font-bold text-content-tertiary uppercase tracking-wider">
            Past Moderation History ({pastSubmissions.length})
          </h3>

          <div className="space-y-2">
            {pastSubmissions.slice(0, 10).map((sub) => (
              <div
                key={sub.id}
                className="flex items-center justify-between bg-surface-1 border border-edge-1 p-3 rounded-xl text-xs"
              >
                <div className="flex items-center gap-3">
                  <img
                    src={sub.imageUrl}
                    alt={sub.menuItemName}
                    className="w-10 h-10 rounded-lg object-cover border border-edge-2"
                  />
                  <div>
                    <span className="font-semibold text-content block">{sub.menuItemName}</span>
                    <span className="text-content-muted text-[11px]">
                      {sub.phone} • {sub.vendorName}
                    </span>
                  </div>
                </div>

                <span
                  className={`px-3 py-1 rounded-full text-[11px] font-semibold uppercase border ${
                    sub.status === "approved"
                      ? "bg-emerald-500/10 text-emerald-ink border-emerald-500/20"
                      : "bg-red-500/10 text-danger-ink border-red-500/20"
                  }`}
                >
                  {sub.status}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
