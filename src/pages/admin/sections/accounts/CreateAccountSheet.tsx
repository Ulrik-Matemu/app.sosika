import { useState } from "react";
import { Link } from "react-router-dom";
import { Wand2 } from "lucide-react";
import { Button, Field, Input, Select, Sheet, Tabs, notify } from "../../../../components/admin/ui";
import { adminCreateAccount, type AccountType, type CreateAccountInput } from "../../../../services/workerApi";
import { SecretBox } from "./Secret";
import { randomSecret, type AccountRow } from "./useAccounts";

const TYPES: { key: AccountType; label: string }[] = [
  { key: "customer", label: "Customer" },
  { key: "vendor", label: "Vendor login" },
  { key: "rider", label: "Rider" },
];

export function CreateAccountSheet({ initial, vendorsWithoutLogin, onClose, onCreated }: { initial: AccountType; vendorsWithoutLogin: AccountRow[]; onClose: () => void; onCreated: () => void }) {
  const [type, setType] = useState<AccountType>(initial);
  const [f, setF] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ title: string; lines: { label: string; value: string }[] } | null>(null);
  const set = (k: string) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const val = (k: string) => (f[k] ?? "").trim();

  const secretField = (k: string, kind: "password" | "pin") => (
    <div className="flex gap-2">
      <Input id={`new-${k}`} value={f[k] ?? ""} onChange={set(k)} className="font-mono" autoComplete="off" inputMode={kind === "pin" ? "numeric" : undefined} placeholder={kind === "pin" ? "6 digits" : "8 or more characters"} />
      <Button onClick={() => setF((x) => ({ ...x, [k]: randomSecret(kind) }))}>
        <Wand2 className="h-3.5 w-3.5" /> Generate
      </Button>
    </div>
  );

  const ready =
    type === "customer" ? val("displayName").length >= 2 && val("phone").length >= 9 :
    type === "vendor" ? Boolean(val("vendorId")) && val("email").includes("@") && val("password").length >= 8 :
    val("fullName").length >= 3 && val("phone").length >= 9 && /^\d{6}$/.test(val("pin"));

  const create = async () => {
    const input: CreateAccountInput =
      type === "customer" ? { type, displayName: val("displayName"), phone: val("phone"), ...(val("email") ? { email: val("email") } : {}) } :
      type === "vendor" ? { type, vendorId: val("vendorId"), email: val("email"), password: val("password") } :
      { type, fullName: val("fullName"), phone: val("phone"), pin: val("pin") };
    setBusy(true);
    try {
      await adminCreateAccount(input);
      notify.success("Account created");
      onCreated();
      if (input.type === "vendor") setDone({ title: "Vendor login created", lines: [{ label: "Email", value: input.email }, { label: "Password", value: input.password }] });
      else if (input.type === "rider") setDone({ title: "Rider created", lines: [{ label: "Phone", value: input.phone }, { label: "PIN", value: input.pin }] });
      else onClose();
    } catch (e) {
      notify.error("Couldn't create the account", e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} title={done ? done.title : "Create an account"} description="Admin accounts aren't created here.">
      {done ? (
        <div className="space-y-4">
          <SecretBox lines={done.lines} />
          <Button onClick={onClose}>Done</Button>
        </div>
      ) : (
        <div className="space-y-4">
          <Tabs value={type} onChange={(t) => { setType(t); setF({}); }} items={TYPES} />

          {type === "customer" && (
            <>
              <Field label="Name" htmlFor="new-displayName"><Input id="new-displayName" value={f.displayName ?? ""} onChange={set("displayName")} /></Field>
              <Field label="Phone" hint="They sign in with an SMS code sent to this number." htmlFor="new-phone"><Input id="new-phone" type="tel" value={f.phone ?? ""} onChange={set("phone")} placeholder="0712345678" /></Field>
              <Field label="Email (optional)" htmlFor="new-email"><Input id="new-email" type="email" value={f.email ?? ""} onChange={set("email")} /></Field>
            </>
          )}

          {type === "vendor" && (
            <>
              <Field label="Vendor" hint={<>Only vendors without a login are listed. New shop? Add it first under <Link to="/admin/vendors" className="text-accent-ink hover:underline">Vendors → Add vendor</Link>.</>} htmlFor="new-vendorId">
                <Select id="new-vendorId" value={f.vendorId ?? ""} onChange={(e) => setF((x) => ({ ...x, vendorId: e.target.value, email: x.email || vendorsWithoutLogin.find((v) => v.uid === e.target.value)?.email || "" }))}>
                  <option value="">Choose a vendor…</option>
                  {vendorsWithoutLogin.map((v) => <option key={v.uid} value={v.uid}>{v.name}</option>)}
                </Select>
              </Field>
              <Field label="Login email" htmlFor="new-email"><Input id="new-email" type="email" value={f.email ?? ""} onChange={set("email")} /></Field>
              <Field label="Password" hint="You'll see it once to pass on." htmlFor="new-password">{secretField("password", "password")}</Field>
            </>
          )}

          {type === "rider" && (
            <>
              <Field label="Full name" htmlFor="new-fullName"><Input id="new-fullName" value={f.fullName ?? ""} onChange={set("fullName")} /></Field>
              <Field label="Phone" hint="Riders sign in with this number and a PIN." htmlFor="new-phone"><Input id="new-phone" type="tel" value={f.phone ?? ""} onChange={set("phone")} placeholder="0712345678" /></Field>
              <Field label="PIN" hint="6 digits. They still need to submit documents and be approved before they can ride." htmlFor="new-pin">{secretField("pin", "pin")}</Field>
            </>
          )}

          <Button variant="primary" onClick={create} loading={busy} disabled={!ready}>Create account</Button>
        </div>
      )}
    </Sheet>
  );
}
