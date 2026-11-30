/** Vendors, read once (a few dozen docs) for names and directory views. */
import { useEffect, useState } from "react";
import { collection, getDocs } from "firebase/firestore";
import { db } from "../../../firebase";

export interface VendorLite {
  id: string;
  name: string;
  phone: string;
  approved: boolean;
  open: boolean;
  tier: string;
  hasLogin: boolean;
  raw: Record<string, unknown>;
}

export function toVendorLite(id: string, v: Record<string, unknown>): VendorLite {
  const listing = (v.listing_data || {}) as Record<string, unknown>;
  const auth = (v.auth_info || {}) as Record<string, unknown>;
  const sub = (v.subscription || {}) as Record<string, unknown>;
  return {
    id,
    name: String(v.name || listing.name || "Unnamed vendor"),
    phone: String(v.phone || listing.phone || auth.phone_number || ""),
    approved: Boolean(v.is_approved || auth.is_approved),
    open: v.is_open === true || listing.is_open === true,
    tier: String(sub.tier || "free"),
    hasLogin: Boolean(auth.email || auth.uid),
    raw: v,
  };
}

export function useVendors() {
  const [vendors, setVendors] = useState<VendorLite[]>([]);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    getDocs(collection(db, "vendors"))
      .then((s) => setVendors(s.docs.map((d) => toVendorLite(d.id, d.data()))))
      .catch((e) => console.warn("[admin] vendors failed:", e))
      .finally(() => setLoading(false));
  }, [tick]);
  return { vendors, byId: new Map(vendors.map((v) => [v.id, v])), loading, reload: () => setTick((t) => t + 1) };
}
