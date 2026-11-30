
import { notify } from "./ui";
import { useState, useEffect } from "react";
import { db } from "../../firebase";
import {
  collection,
  getDocs,
  doc,
  updateDoc
} from "firebase/firestore";
import { Vendor } from "../../pages/mood/types/types";

import EditVendorModal from "./EditVendorModal";
import {
  Store,
  Edit2,
  Phone
} from "lucide-react";

import { AddVendorForm } from "./vendors/AddVendorForm";
import { AddMenuItemForm } from "./vendors/AddMenuItemForm";
import { AddMenuItemsInBulkForm } from "./vendors/AddMenuItemsInBulkForm";
export default function VendorManager() {
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [loadingVendors, setLoadingVendors] = useState(true);
  const [activeSubTab, setActiveSubTab] = useState<"directory" | "add_vendor" | "add_item" | "bulk_item">("directory");
  const [editingVendor, setEditingVendor] = useState<Vendor | null>(null);

  const fetchVendors = async () => {
    setLoadingVendors(true);
    try {
      const vendorsCollection = collection(db, "vendors");
      const vendorSnapshot = await getDocs(vendorsCollection);
      const vendorsList = vendorSnapshot.docs.map((d) => ({
        ...d.data(),
        id: d.id,
      })) as Vendor[];
      setVendors(vendorsList);
    } catch (err) {
      console.error("Error fetching vendors:", err);
    } finally {
      setLoadingVendors(false);
    }
  };

  useEffect(() => {
    fetchVendors();
  }, []);

  const toggleVendorApproval = async (vendorId: string, currentApproved: boolean) => {
    try {
      await updateDoc(doc(db, "vendors", vendorId), {
        is_approved: !currentApproved,
        "auth_info.is_approved": !currentApproved,
      });
      fetchVendors();
    } catch (err) {
      console.error("Approval toggle error:", err);
      notify.error("Failed to toggle vendor approval status.");
    }
  };

  const toggleVendorOpenState = async (vendorId: string, currentOpen: boolean) => {
    try {
      await updateDoc(doc(db, "vendors", vendorId), {
        is_open: !currentOpen,
        "listing_data.is_open": !currentOpen,
      });
      fetchVendors();
    } catch (err) {
      console.error("Open state toggle error:", err);
      notify.error("Failed to toggle vendor open state.");
    }
  };

  return (
    <div className="space-y-6 font-sans">
      {/* Sub Tab Navigation */}
      <div className="flex items-center gap-2 bg-surface-1 border border-edge-2 p-1.5 rounded-xl overflow-x-auto">
        <button
          onClick={() => setActiveSubTab("directory")}
          className={`px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
            activeSubTab === "directory" ? "bg-sosika-cyan text-on-accent " : "text-content-tertiary hover:text-content"
          }`}
        >
          Vendor Directory ({vendors.length})
        </button>
        <button
          onClick={() => setActiveSubTab("add_vendor")}
          className={`px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
            activeSubTab === "add_vendor" ? "bg-sosika-cyan text-on-accent " : "text-content-tertiary hover:text-content"
          }`}
        >
          + Add New Vendor
        </button>
        <button
          onClick={() => setActiveSubTab("add_item")}
          className={`px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
            activeSubTab === "add_item" ? "bg-sosika-cyan text-on-accent " : "text-content-tertiary hover:text-content"
          }`}
        >
          + Add Single Item
        </button>
        <button
          onClick={() => setActiveSubTab("bulk_item")}
          className={`px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
            activeSubTab === "bulk_item" ? "bg-sosika-cyan text-on-accent " : "text-content-tertiary hover:text-content"
          }`}
        >
          📁 Bulk JSON Import
        </button>
      </div>

      {/* Directory Tab */}
      {activeSubTab === "directory" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-content uppercase tracking-wider">
              Registered Merchant Spots
            </h3>
            <button
              onClick={fetchVendors}
              className="bg-surface-2 border border-edge-2 text-xs px-3 py-1.5 rounded-lg text-content-secondary hover:text-content"
            >
              Refresh Directory
            </button>
          </div>

          {loadingVendors ? (
            <div className="p-8 text-center text-content-muted text-xs">Loading vendors...</div>
          ) : vendors.length === 0 ? (
            <div className="bg-surface-1 border border-edge-2 p-8 rounded-xl text-center text-content-tertiary text-xs">
              No vendors registered yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {vendors.map((v) => {
                const vAny = v as any;
                const isApproved = vAny.is_approved === true || vAny.auth_info?.is_approved === true;
                const isOpen = v.is_open === true || vAny.listing_data?.is_open === true;
                const phoneNum = vAny.auth_info?.phone_number || vAny.phone || vAny.listing_data?.phone || "No phone";
                const subTier = vAny.subscription?.tier || "free";

                return (
                  <div
                    key={v.id}
                    className="bg-surface-1 border border-edge-2 rounded-xl p-4 space-y-3"
                  >
                    <div className="flex gap-3">
                      {v.cover_image_url ? (
                        <img
                          src={v.cover_image_url}
                          alt={v.name}
                          className="w-16 h-16 rounded-lg object-cover border border-edge-3 shrink-0"
                        />
                      ) : (
                        <div className="w-16 h-16 rounded-lg bg-surface-2 border border-edge-2 flex items-center justify-center text-content-faint shrink-0">
                          <Store size={24} />
                        </div>
                      )}

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h4 className="font-semibold text-sm text-content truncate">{v.name}</h4>
                          <span
                            className={`text-[11px] font-bold uppercase px-2 py-0.5 rounded-full border ${
                              isApproved
                                ? "bg-emerald-500/10 text-emerald-ink border-emerald-500/20"
                                : "bg-amber-500/10 text-amber-ink border-amber-500/20"
                            }`}
                          >
                            {isApproved ? "Approved" : "Pending"}
                          </span>

                          <span
                            className={`text-[11px] font-bold uppercase px-2 py-0.5 rounded-full border ${
                              subTier === "premium"
                                ? "bg-violet-600/10 text-violet-ink border-violet-500/20"
                                : "bg-surface-3 text-content-tertiary border-edge-3"
                            }`}
                          >
                            {subTier}
                          </span>
                        </div>

                        <p className="text-xs text-content-tertiary">
                          Owner: <span className="text-content-secondary">{v.owner_name || vAny.auth_info?.owner_name || "N/A"}</span>
                        </p>

                        <div className="flex items-center gap-3 text-[11px] text-content-tertiary font-mono flex-wrap">
                          <span className="flex items-center gap-1">
                            <Phone size={11} className="text-accent-ink" />
                            <span>+{phoneNum}</span>
                          </span>
                          <span className="text-content-faint">|</span>
                          <span>ID: {v.id.substring(0, 10)}...</span>
                        </div>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-edge-2 flex items-center justify-between gap-2 text-xs flex-wrap sm:flex-nowrap">
                      <button
                        onClick={() => toggleVendorApproval(v.id, isApproved)}
                        className={`flex-1 py-1.5 px-2 rounded-lg font-bold transition-all cursor-pointer whitespace-nowrap ${
                          isApproved
                            ? "bg-red-500/10 hover:bg-red-500/20 text-danger-ink border border-red-500/20"
                            : "bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-ink border border-emerald-500/20"
                        }`}
                      >
                        {isApproved ? "Deactivate" : "Approve"}
                      </button>

                      <button
                        onClick={() => toggleVendorOpenState(v.id, isOpen)}
                        className={`flex-1 py-1.5 px-2 rounded-lg font-bold transition-all cursor-pointer whitespace-nowrap ${
                          isOpen
                            ? "bg-sosika-cyan/10 hover:bg-sosika-cyan/20 text-accent-ink border border-sosika-cyan/20"
                            : "bg-surface-3 text-content-tertiary border border-edge-3"
                        }`}
                      >
                        {isOpen ? "Online" : "Offline"}
                      </button>

                      <button
                        onClick={() => setEditingVendor(v)}
                        className="py-1.5 px-3 rounded-lg font-semibold bg-violet-600 hover:brightness-95 text-on-accent transition-all cursor-pointer flex items-center gap-1 shrink-0"
                        title="Edit vendor profile, auth credentials, and geolocation"
                      >
                        <Edit2 size={13} />
                        <span>Edit Data</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Add New Vendor Tab */}
      {activeSubTab === "add_vendor" && (
        <AddVendorForm onVendorAdded={fetchVendors} />
      )}

      {/* Add Single Menu Item Tab */}
      {activeSubTab === "add_item" && (
        <AddMenuItemForm vendors={vendors} />
      )}

      {/* Bulk JSON Import Tab */}
      {activeSubTab === "bulk_item" && (
        <AddMenuItemsInBulkForm vendors={vendors} />
      )}

      {/* Edit Vendor Modal */}
      {editingVendor && (
        <EditVendorModal
          vendor={editingVendor}
          onClose={() => setEditingVendor(null)}
          onVendorUpdated={fetchVendors}
        />
      )}
    </div>
  );
}

/* --- ADD VENDOR FORM --- */
