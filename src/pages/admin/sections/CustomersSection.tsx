import { useEffect, useMemo, useState } from "react";
import { collection, doc, getCountFromServer, getDoc, getDocs, limit, orderBy, query, where } from "firebase/firestore";
import { Search, ShieldOff, ShieldCheck, LogOut } from "lucide-react";
import { db } from "../../../firebase";
import { Badge, Button, DataTable, DetailList, Input, PageHeader, Panel, Sheet, dateTime, int, orderCode, statusMeta, timeAgo, toDate, tzs, notify, useConfirm, type Column } from "../../../components/admin/ui";
import { adminLookupUser, adminRevokeUserSessions, adminSetUserDisabled, type AdminAuthUser } from "../../../services/workerApi";
import type { AdminOrder } from "../../../components/admin/data/orders";

interface UserRow {
  uid: string;
  displayName?: string | null;
  email?: string | null;
  phone?: string | null;
  createdAt?: unknown;
  updatedAt?: unknown;
}

const USER_LIMIT = 500;

/** 0712…, 255712…, +255712… -> the forms Sosika stores phones in. */
function phoneForms(raw: string) {
  const d = raw.replace(/\D/g, "");
  const nine = d.slice(-9);
  return nine.length === 9 ? { digits: `255${nine}`, e164: `+255${nine}` } : null;
}

function UserSheet({ user, onClose }: { user: UserRow; onClose: () => void }) {
  const confirm = useConfirm();
  const [auth, setAuth] = useState<AdminAuthUser | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [orders, setOrders] = useState<AdminOrder[] | null>(null);
  const [wallet, setWallet] = useState<number | null>(null);
  const [pass, setPass] = useState<Record<string, unknown> | null>(null);
  const [devices, setDevices] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    adminLookupUser(user.uid)
      .then((r) => setAuth(r.user))
      .catch((e) => setAuthError(e instanceof Error ? e.message : String(e)));
    const phone = phoneForms(String(user.phone || auth?.phoneNumber || ""));
    const byUser = getDocs(query(collection(db, "orders"), where("userId", "==", user.uid), limit(50)));
    const byPhone = phone ? getDocs(query(collection(db, "orders"), where("phone", "==", phone.digits), limit(50))) : Promise.resolve(null);
    Promise.all([byUser, byPhone])
      .then(([a, b]) => {
        const m = new Map<string, AdminOrder>();
        for (const s of [a, b]) s?.docs.forEach((d) => m.set(d.id, { id: d.id, ...(d.data() as Omit<AdminOrder, "id">) } as AdminOrder));
        setOrders([...m.values()].sort((x, y) => (toDate(y.timestamp)?.getTime() || 0) - (toDate(x.timestamp)?.getTime() || 0)));
      })
      .catch(() => setOrders([]));
    if (phone) {
      getDoc(doc(db, "wallets", phone.e164)).then((s) => setWallet(Number(s.data()?.balance) || 0)).catch(() => setWallet(null));
      getDoc(doc(db, "freeDeliveryPass", phone.digits)).then((s) => setPass(s.exists() ? s.data() : null)).catch(() => setPass(null));
    }
    getCountFromServer(query(collection(db, "fcm_tokens"), where("userId", "==", user.uid)))
      .then((s) => setDevices(s.data().count))
      .catch(() => setDevices(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.uid]);

  const setDisabled = async (disabled: boolean) => {
    const ok = await confirm({
      title: disabled ? "Block this account from signing in?" : "Let this account sign in again?",
      description: disabled
        ? "They're signed out within about an hour and can't sign back in. Guest checkout with their phone still works (that's not tied to the account)."
        : "They can sign in again straight away.",
      confirmLabel: disabled ? "Block sign-in" : "Unblock",
      tone: disabled ? "danger" : "primary",
    });
    if (!ok) return;
    setBusy("disable");
    try {
      await adminSetUserDisabled(user.uid, disabled);
      setAuth((a) => (a ? { ...a, disabled } : a));
      notify.success(disabled ? "Sign-in blocked" : "Sign-in allowed");
    } catch (e) {
      notify.error("Couldn't change the account", e);
    } finally {
      setBusy(null);
    }
  };

  const revoke = async () => {
    if (!(await confirm({ title: "Sign this account out everywhere?", description: "Every device has to sign in again (within about an hour).", confirmLabel: "Sign out everywhere" }))) return;
    setBusy("revoke");
    try {
      await adminRevokeUserSessions(user.uid);
      notify.success("Signed out everywhere");
    } catch (e) {
      notify.error("Couldn't sign them out", e);
    } finally {
      setBusy(null);
    }
  };

  const spent = (orders || []).filter((o) => !["declined", "expired", "cancelled"].includes(o.status)).reduce((n, o) => n + (Number(o.totalAmount) || 0), 0);

  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={
        <span className="flex items-center gap-2">
          {user.displayName || user.email || user.phone || "Customer"}
          {auth?.disabled && <Badge tone="danger">blocked</Badge>}
          {auth?.admin && <Badge tone="violet">admin</Badge>}
        </span>
      }
      description={`uid ${user.uid}`}
      footer={
        auth && !auth.admin ? (
          <>
            <Button size="sm" onClick={revoke} loading={busy === "revoke"} disabled={Boolean(busy)}>
              <LogOut className="h-3.5 w-3.5" /> Sign out everywhere
            </Button>
            {auth.disabled ? (
              <Button size="sm" variant="success" onClick={() => setDisabled(false)} loading={busy === "disable"} disabled={Boolean(busy)}>
                <ShieldCheck className="h-3.5 w-3.5" /> Unblock
              </Button>
            ) : (
              <Button size="sm" variant="danger" onClick={() => setDisabled(true)} loading={busy === "disable"} disabled={Boolean(busy)}>
                <ShieldOff className="h-3.5 w-3.5" /> Block sign-in
              </Button>
            )}
          </>
        ) : undefined
      }
    >
      <div className="space-y-5">
        <DetailList
          items={[
            { label: "Email", value: user.email || auth?.email || "—" },
            { label: "Phone", value: user.phone || auth?.phoneNumber || "—" },
            { label: "Signs in with", value: auth ? auth.providers.map((p) => p.replace(".com", "")).join(", ") || "—" : authError ? "unknown" : "…" },
            { label: "Account created", value: dateTime(auth?.createdAt || user.createdAt) },
            { label: "Last sign-in", value: auth?.lastSignInAt ? timeAgo(auth.lastSignInAt) : "—" },
            { label: "Devices with push", value: devices === null ? "—" : int(devices) },
          ]}
        />
        {authError && <p className="text-xs text-danger-ink">Couldn't load the sign-in account: {authError}</p>}

        <DetailList
          items={[
            { label: "Orders", value: orders === null ? "…" : `${int(orders.length)}${orders.length >= 50 ? "+" : ""}` },
            { label: "Spent", value: orders === null ? "…" : tzs(spent) },
            { label: "Sosika Cash", value: wallet === null ? "—" : tzs(wallet) },
            { label: "Free-delivery pass", value: pass ? `${int(pass.usesLeft ?? pass.remaining ?? 0)} uses left` : "—" },
          ]}
        />

        <section>
          <h4 className="mb-2 text-xs font-medium text-content-muted">Recent orders</h4>
          <div className="divide-y divide-edge-1 rounded-lg border border-edge-2">
            {orders?.length === 0 && <p className="px-3 py-2 text-sm text-content-muted">No orders found for this account or phone.</p>}
            {(orders || []).slice(0, 10).map((o) => {
              const m = statusMeta(o.status);
              return (
                <div key={o.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <span className="font-mono text-[13px] text-content">{orderCode(o.id)}</span>
                  <span className="truncate text-content-muted">{o.vendor_name}</span>
                  <span className="tabular-nums text-content-secondary">{tzs(o.totalAmount)}</span>
                  <Badge tone={m.tone}>{m.label}</Badge>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </Sheet>
  );
}

export default function CustomersSection() {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<UserRow | null>(null);

  useEffect(() => {
    getDocs(query(collection(db, "users"), orderBy("updatedAt", "desc"), limit(USER_LIMIT)))
      .then((s) => setUsers(s.docs.map((d) => ({ uid: d.id, ...(d.data() as Omit<UserRow, "uid">) }))))
      .catch((e) => notify.error("Couldn't load customers", e))
      .finally(() => setLoading(false));
  }, []);

  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return users;
    const digits = t.replace(/\D/g, "").slice(-9);
    return users.filter(
      (u) =>
        u.uid.toLowerCase().includes(t) ||
        String(u.email || "").toLowerCase().includes(t) ||
        String(u.displayName || "").toLowerCase().includes(t) ||
        (digits.length >= 4 && String(u.phone || "").replace(/\D/g, "").includes(digits))
    );
  }, [users, q]);

  const columns: Column<UserRow>[] = [
    { key: "name", header: "Customer", cell: (u) => <span className="text-content">{u.displayName || "—"}</span>, sortValue: (u) => String(u.displayName || "") },
    { key: "email", header: "Email", cell: (u) => u.email || "—", hideOnMobile: true },
    { key: "phone", header: "Phone", cell: (u) => <span className="font-mono text-[13px]">{u.phone || "—"}</span> },
    { key: "joined", header: "Joined", cell: (u) => dateTime(u.createdAt), sortValue: (u) => toDate(u.createdAt)?.getTime() ?? 0, hideOnMobile: true },
    { key: "seen", header: "Last active", cell: (u) => timeAgo(u.updatedAt), sortValue: (u) => toDate(u.updatedAt)?.getTime() ?? 0 },
  ];

  return (
    <>
      <PageHeader title="Customers" description="Signed-in customers. Guests who only order by phone appear in Orders and Customer insights." />
      <Panel>
        <div className="flex items-center justify-between gap-3 border-b border-edge-2 p-3">
          <span className="text-sm text-content-muted">
            {int(filtered.length)} {filtered.length === 1 ? "customer" : "customers"}
            {users.length >= USER_LIMIT ? ` (most recent ${USER_LIMIT})` : ""}
          </span>
          <div className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-content-faint" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, email, phone or uid" className="pl-8" />
          </div>
        </div>
        <DataTable rows={filtered} columns={columns} rowKey={(u) => u.uid} loading={loading} onRowClick={setSelected} initialSort={{ key: "seen", dir: "desc" }} />
      </Panel>
      {selected && <UserSheet key={selected.uid} user={selected} onClose={() => setSelected(null)} />}
    </>
  );
}
