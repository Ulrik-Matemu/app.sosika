import { useCallback, useEffect, useMemo, useState } from "react";
import { collection, getDocs, limit, orderBy, query } from "firebase/firestore";
import { db } from "../../../../firebase";
import { toVendorLite } from "../../../../components/admin/data/vendors";
import type { AccountType } from "../../../../services/workerApi";
import type { Tone } from "../../../../components/admin/ui";

export interface AccountRow {
  type: AccountType;
  uid: string;
  name: string;
  phone: string;
  email: string;
  status: { label: string; tone: Tone };
  createdAt?: unknown;
  /** The document as stored, for the edit form. */
  raw: Record<string, unknown>;
}

const LIMIT = 500;

const RIDER_STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "Signing up", tone: "neutral" },
  submitted: { label: "Waiting for review", tone: "warning" },
  needs_resubmission: { label: "Asked to resubmit", tone: "warning" },
  approved: { label: "Approved", tone: "success" },
  rejected: { label: "Rejected", tone: "danger" },
};

const str = (v: unknown) => (typeof v === "string" ? v : "");

export function useAccounts() {
  const [rows, setRows] = useState<Record<AccountType, AccountRow[]>>({ customer: [], vendor: [], rider: [] });
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    setLoading(true);
    Promise.allSettled([
      getDocs(query(collection(db, "users"), orderBy("updatedAt", "desc"), limit(LIMIT))),
      getDocs(collection(db, "vendors")),
      getDocs(query(collection(db, "riders"), limit(LIMIT))),
    ]).then(([u, v, r]) => {
      if (!live) return;
      const customers: AccountRow[] =
        u.status === "fulfilled"
          ? u.value.docs.map((d) => {
              const x = d.data();
              return { type: "customer", uid: d.id, name: str(x.displayName) || str(x.email) || str(x.phone) || "Customer", phone: str(x.phone), email: str(x.email), status: { label: "Customer", tone: "neutral" }, createdAt: x.createdAt, raw: x };
            })
          : [];
      const vendors: AccountRow[] =
        v.status === "fulfilled"
          ? v.value.docs.map((d) => {
              const lite = toVendorLite(d.id, d.data());
              const auth = (lite.raw.auth_info || {}) as Record<string, unknown>;
              return {
                type: "vendor",
                uid: d.id,
                name: lite.name,
                phone: lite.phone,
                email: str(auth.email),
                status: lite.approved ? { label: "Approved", tone: "success" } : { label: "Not approved", tone: "warning" },
                createdAt: lite.raw.created_at ?? auth.created_at,
                raw: lite.raw,
              };
            })
          : [];
      const riders: AccountRow[] =
        r.status === "fulfilled"
          ? r.value.docs.map((d) => {
              const x = d.data();
              const st = RIDER_STATUS[str(x.verificationStatus)] || { label: str(x.verificationStatus) || "—", tone: "neutral" as Tone };
              return { type: "rider", uid: d.id, name: str(x.fullName) || "Rider", phone: str(x.phoneNumber), email: str(x.pinEmail), status: x.isSuspended ? { label: "Suspended", tone: "danger" } : st, createdAt: x.createdAt, raw: x };
            })
          : [];
      setRows({ customer: customers, vendor: vendors, rider: riders });
      setLoading(false);
    });
    return () => {
      live = false;
    };
  }, [tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const vendorsWithoutLogin = useMemo(() => rows.vendor.filter((v) => !str((v.raw.auth_info as Record<string, unknown> | undefined)?.email)), [rows.vendor]);
  return { rows, loading, reload, vendorsWithoutLogin };
}

/** A random sign-in secret the admin can hand over. No look-alike characters. */
export function randomSecret(kind: "password" | "pin"): string {
  const alphabet = kind === "pin" ? "0123456789" : "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const length = kind === "pin" ? 6 : 12;
  const bytes = crypto.getRandomValues(new Uint32Array(length));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

export const matches = (r: AccountRow, term: string) => {
  const t = term.trim().toLowerCase();
  if (!t) return true;
  const digits = t.replace(/\D/g, "").slice(-9);
  return (
    r.uid.toLowerCase().includes(t) ||
    r.name.toLowerCase().includes(t) ||
    r.email.toLowerCase().includes(t) ||
    (digits.length >= 4 && r.phone.replace(/\D/g, "").includes(digits))
  );
};
