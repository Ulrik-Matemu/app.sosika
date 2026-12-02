import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ExternalLink, KeyRound, LogIn, LogOut, ShieldCheck, ShieldOff, Wand2 } from "lucide-react";
import { Badge, Button, DetailList, Field, Input, Sheet, Tabs, dateTime, notify, timeAgo, useConfirm } from "../../../../components/admin/ui";
import {
  adminCreateAccount,
  adminImpersonate,
  adminLookupUser,
  adminResetCredential,
  adminRevokeUserSessions,
  adminSetUserDisabled,
  adminUpdateAccount,
  type AdminAuthUser,
} from "../../../../services/workerApi";
import { useAdminSession } from "../../../../components/my-components/adminSession";
import { can } from "../../../../lib/adminRole";
import { SecretBox } from "./Secret";
import { ActivityTab } from "./ActivityTab";
import { impersonationUrl } from "../../../../lib/impersonation";
import { randomSecret, type AccountRow } from "./useAccounts";

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The editable fields for each account type, with where their current value lives. */
function fieldsFor(row: AccountRow): { key: string; label: string; value: string; type?: string; hint?: string }[] {
  const r = row.raw;
  const auth = (r.auth_info || {}) as Record<string, unknown>;
  if (row.type === "customer")
    return [
      { key: "displayName", label: "Name", value: str(r.displayName) },
      { key: "email", label: "Email", value: str(r.email), type: "email" },
      { key: "phone", label: "Phone", value: str(r.phone), type: "tel", hint: "Their orders, Sosika Cash and free-delivery pass are tied to the phone number, so changing it doesn't move them." },
    ];
  if (row.type === "vendor")
    return [
      { key: "ownerName", label: "Owner name", value: str(auth.owner_name) || str(r.owner_name) },
      { key: "email", label: "Login email", value: str(auth.email), type: "email", hint: "Changing it changes what they sign in with." },
      { key: "phone", label: "Phone", value: str(auth.phone_number) || str(r.phone), type: "tel", hint: "Where order SMS go (unless you set a different phone under SMS → Routing)." },
    ];
  return [
    { key: "fullName", label: "Full name", value: str(r.fullName) },
    { key: "phone", label: "Phone", value: str(r.phoneNumber), type: "tel", hint: "Riders sign in with their phone and PIN, so this also changes their sign-in." },
  ];
}

function DetailsTab({ row, onSaved }: { row: AccountRow; onSaved: () => void }) {
  const confirm = useConfirm();
  const { role } = useAdminSession();
  const readOnly = !can(role, "accountsWrite");
  const fields = fieldsFor(row);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.key, f.value])));
  const [saving, setSaving] = useState(false);
  const changed = Object.fromEntries(fields.filter((f) => values[f.key].trim() !== f.value).map((f) => [f.key, values[f.key].trim()]));
  const dirty = Object.keys(changed).length > 0;

  const save = async () => {
    if (row.type === "customer" && "phone" in changed) {
      const ok = await confirm({
        title: "Change this customer's phone number?",
        description: "Their past orders, Sosika Cash and free-delivery pass stay with the old number. Only change it if they've really switched numbers.",
        confirmLabel: "Change phone",
        tone: "danger",
      });
      if (!ok) return;
    }
    setSaving(true);
    try {
      await adminUpdateAccount(row.type, row.uid, changed);
      notify.success("Saved");
      onSaved();
    } catch (e) {
      notify.error("Couldn't save", e);
    } finally {
      setSaving(false);
    }
  };

  return (
    <fieldset disabled={readOnly} className="space-y-4">
      {readOnly && <p className="rounded-lg border border-edge-2 bg-surface-1 px-3 py-2 text-xs text-content-muted">Your access level ({role}) can look but not edit. Ask an owner to change these details.</p>}
      {fields.map((f) => (
        <Field key={f.key} label={f.label} hint={f.hint} htmlFor={`acct-${f.key}`}>
          <Input id={`acct-${f.key}`} type={f.type} value={values[f.key]} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} />
        </Field>
      ))}
      {!readOnly && (
        <Button variant="primary" onClick={save} loading={saving} disabled={!dirty}>
          Save changes
        </Button>
      )}
      <p className="text-xs text-content-muted">
        {row.type === "vendor" && (
          <>
            Shop profile, menu and approval are in <Link to="/admin/vendors" className="text-accent-ink hover:underline">Vendors</Link>.{" "}
          </>
        )}
        {row.type === "rider" && (
          <>
            Documents and approval are in <Link to="/admin/riders" className="text-accent-ink hover:underline">Riders</Link>.{" "}
          </>
        )}
        Every change is recorded in the Audit log.
      </p>
    </fieldset>
  );
}

function SecurityTab({ row }: { row: AccountRow }) {
  const confirm = useConfirm();
  const { role } = useAdminSession();
  const canBlock = can(role, "block");
  const canWrite = can(role, "accountsWrite");
  const [auth, setAuth] = useState<AdminAuthUser | null | undefined>(undefined); // undefined = loading, null = no sign-in
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [secret, setSecret] = useState("");
  const [email, setEmail] = useState(str(((row.raw.auth_info || {}) as Record<string, unknown>).email));
  const [shown, setShown] = useState<{ label: string; value: string }[] | null>(null);
  const kind = row.type === "rider" ? "pin" : "password";

  const load = () =>
    adminLookupUser(row.uid)
      .then((r) => setAuth(r.user))
      .catch((e) => {
        const m = e instanceof Error ? e.message : String(e);
        if (/No sign-in account/i.test(m)) setAuth(null);
        else setError(m);
      });
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.uid]);

  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    try {
      await fn();
    } catch (e) {
      notify.error("That didn't work", e);
    } finally {
      setBusy(null);
    }
  };

  const setDisabled = async (disabled: boolean) => {
    if (!(await confirm({ title: disabled ? "Block this account from signing in?" : "Let this account sign in again?", description: disabled ? "They're signed out within about an hour and can't sign back in." : "They can sign in again straight away.", confirmLabel: disabled ? "Block sign-in" : "Unblock", tone: disabled ? "danger" : "primary" }))) return;
    await run("disable", async () => {
      await adminSetUserDisabled(row.uid, disabled);
      setAuth((a) => (a ? { ...a, disabled } : a));
      notify.success(disabled ? "Sign-in blocked" : "Sign-in allowed");
    });
  };

  const revoke = async () => {
    if (!(await confirm({ title: "Sign this account out everywhere?", description: "Every device has to sign in again (within about an hour).", confirmLabel: "Sign out everywhere" }))) return;
    await run("revoke", async () => {
      await adminRevokeUserSessions(row.uid);
      notify.success("Signed out everywhere");
    });
  };

  const reset = async () => {
    const label = kind === "pin" ? "PIN" : "password";
    if (!(await confirm({ title: `Set a new ${label}?`, description: `The old ${label} stops working and they're signed out everywhere.`, confirmLabel: `Set new ${label}` }))) return;
    await run("reset", async () => {
      await adminResetCredential(row.type, row.uid, secret);
      setShown([{ label: row.type === "rider" ? "Phone" : "Email", value: row.type === "rider" ? row.phone : row.email }, { label: kind === "pin" ? "PIN" : "Password", value: secret }]);
      setSecret("");
      notify.success(`New ${label} set`);
    });
  };

  const createLogin = async () => {
    await run("create", async () => {
      await adminCreateAccount({ type: "vendor", vendorId: row.uid, email: email.trim(), password: secret });
      setShown([{ label: "Email", value: email.trim() }, { label: "Password", value: secret }]);
      setSecret("");
      notify.success("Login created");
      await load();
    });
  };

  if (error) return <p className="text-sm text-danger-ink">Couldn't load the sign-in account: {error}</p>;
  if (auth === undefined) return <p className="text-sm text-content-muted">Loading…</p>;

  const secretField = (
    <div className="flex gap-2">
      <Input value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={kind === "pin" ? "6 digits" : "8 or more characters"} inputMode={kind === "pin" ? "numeric" : undefined} autoComplete="off" aria-label={kind === "pin" ? "New PIN" : "New password"} className="font-mono" />
      <Button onClick={() => setSecret(randomSecret(kind))} title="Generate one">
        <Wand2 className="h-3.5 w-3.5" /> Generate
      </Button>
    </div>
  );

  return (
    <div className="space-y-5">
      {shown && <SecretBox lines={shown} />}

      {auth === null ? (
        <div className="space-y-3">
          <p className="text-sm text-content-secondary">This {row.type} has no sign-in yet.</p>
          {row.type === "vendor" && canWrite ? (
            <>
              <Field label="Login email" htmlFor="acct-login-email">
                <Input id="acct-login-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
              <Field label="Password" hint="You'll be shown it once to pass on." htmlFor="acct-login-pw">
                {secretField}
              </Field>
              <Button variant="primary" onClick={createLogin} loading={busy === "create"} disabled={!email.trim() || secret.length < 8}>
                Create login
              </Button>
            </>
          ) : (
            <p className="text-xs text-content-muted">{row.type === "vendor" ? "An owner can create this vendor's login." : "Customers and riders get their sign-in when they sign up or when you create the account from the Accounts page."}</p>
          )}
        </div>
      ) : (
        <>
          <DetailList
            items={[
              { label: "Status", value: auth.disabled ? <Badge tone="danger">blocked</Badge> : <Badge tone="success">can sign in</Badge> },
              { label: "Signs in with", value: auth.providers.map((p) => p.replace(".com", "")).join(", ") || "—" },
              { label: "Account created", value: dateTime(auth.createdAt) },
              { label: "Last sign-in", value: auth.lastSignInAt ? timeAgo(auth.lastSignInAt) : "—" },
              { label: "Sign-in id", value: <span className="font-mono text-xs">{auth.uid}</span> },
            ]}
          />
          {auth.admin ? (
            <p className="text-xs text-content-muted">This is an admin account. Admins are managed outside the console.</p>
          ) : (
            <>
              {row.type !== "customer" && canWrite && (
                <section className="space-y-2">
                  <h4 className="flex items-center gap-1.5 text-sm font-medium text-content">
                    <KeyRound className="h-3.5 w-3.5" /> {kind === "pin" ? "Reset PIN" : "Reset password"}
                  </h4>
                  {secretField}
                  <Button onClick={reset} loading={busy === "reset"} disabled={kind === "pin" ? !/^\d{6}$/.test(secret) : secret.length < 8}>
                    {kind === "pin" ? "Set new PIN" : "Set new password"}
                  </Button>
                </section>
              )}
              {row.type === "customer" && <p className="text-xs text-content-muted">Customers sign in with Google or an SMS code, so there's no password to reset.</p>}
              {canBlock ? (
              <div className="flex flex-wrap gap-2 border-t border-edge-2 pt-4">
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
              </div>
              ) : (
                <p className="border-t border-edge-2 pt-4 text-xs text-content-muted">Your access level ({role}) can look but not block or sign out accounts.</p>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

const EXPLAIN: Record<AccountRow["type"], string> = {
  customer: "You'll see the app as they do: their orders, wallet and saved details. If you place or cancel an order, that's a real order.",
  vendor: "You'll see their dashboard and menu. Accepting or declining an order texts the customer for real, and menu changes go live.",
  rider: "You'll see their rider app. Their location and push notifications are never touched from your device.",
};

function LoginAsTab({ row }: { row: AccountRow }) {
  const confirm = useConfirm();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);

  const start = async () => {
    const ok = await confirm({
      title: `Log in as ${row.name}?`,
      description: "A new tab opens, signed in as them. It's recorded in the Audit log with your name, and so is every action you take there. Buying or verifying a subscription is blocked from their account.",
      confirmLabel: "Log in as them",
      tone: "danger",
    });
    if (!ok) return;
    setBusy(true);
    setLink(null);
    // Open the tab now, inside the click, so the browser doesn't block it; point it at the link once we have it.
    const tab = window.open("about:blank", "_blank");
    try {
      const r = await adminImpersonate(row.uid, reason.trim());
      const url = impersonationUrl(window.location.origin, { token: r.token, type: row.type, uid: row.uid, name: r.target.name, sessionSeconds: r.sessionSeconds });
      if (tab) tab.location.href = url;
      else setLink(url); // pop-ups blocked: offer a link instead (valid for 2 minutes)
      notify.success(`Logged in as ${r.target.name}`, "Opened in a new tab.");
    } catch (e) {
      tab?.close();
      notify.error("Couldn't log in as them", e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-content-secondary">{EXPLAIN[row.type]}</p>
      <ul className="list-disc space-y-1 pl-5 text-xs text-content-muted">
        <li>Their account must be able to sign in (not blocked).</li>
        <li>The session ends by itself after 60 minutes. A red bar at the top of the tab shows who you are and has an Exit button.</li>
        <li>Your own admin session isn't affected.</li>
      </ul>
      <Field label="Why? (optional, kept in the Audit log)" htmlFor="imp-reason">
        <Input id="imp-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="e.g. Checking the menu prices they reported" />
      </Field>
      <Button variant="danger" onClick={start} loading={busy}>
        <LogIn className="h-3.5 w-3.5" /> Log in as {row.name}
      </Button>
      {link && (
        <p className="text-sm">
          Your browser blocked the new tab.{" "}
          <a href={link} target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-accent-ink hover:underline" onClick={() => setLink(null)}>
            Open it here <ExternalLink className="h-3.5 w-3.5" />
          </a>{" "}
          (link works for 2 minutes)
        </p>
      )}
    </div>
  );
}

export function AccountSheet({ row, onClose, onSaved }: { row: AccountRow; onClose: () => void; onSaved: () => void }) {
  const { role } = useAdminSession();
  const [tab, setTab] = useState<"details" | "security" | "activity" | "login">("details");
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={
        <span className="flex items-center gap-2">
          {row.name}
          <Badge tone={row.status.tone}>{row.status.label}</Badge>
        </span>
      }
      description={`${row.type} · uid ${row.uid}`}
    >
      <Tabs className="mb-4" value={tab} onChange={setTab} items={[{ key: "details", label: "Details" }, { key: "security", label: "Sign-in & security" }, { key: "activity", label: "Activity" }, ...(can(role, "accountsWrite") ? [{ key: "login" as const, label: "Log in as" }] : [])]} />
      {tab === "details" ? <DetailsTab key={fieldsFor(row).map((f) => f.value).join("|")} row={row} onSaved={onSaved} /> : tab === "security" ? <SecurityTab row={row} /> : tab === "activity" ? <ActivityTab row={row} /> : <LoginAsTab row={row} />}
    </Sheet>
  );
}
