import { useEffect, useState } from "react";
import { multiFactor, signOut, TotpMultiFactorGenerator, type TotpSecret } from "firebase/auth";
import QRCode from "qrcode";
import { CheckCircle2, ShieldAlert, ShieldCheck } from "lucide-react";
import { auth } from "../../../firebase";
import { Badge, Button, DetailList, Field, Input, PageHeader, Panel, PanelBody, PanelHeader, notify } from "../../../components/admin/ui";
import { useAdminSession } from "../../../components/my-components/adminSession";
import { adminRequireMfa } from "../../../services/workerApi";
import { ROLE_LABEL, ROLE_SUMMARY, type AdminRole } from "../../../lib/adminRole";

const ROLES: AdminRole[] = ["owner", "support", "viewer"];

/** Turns a Firebase Auth error into something an owner can act on. */
function mfaError(e: unknown): string {
  const code = (e as { code?: string })?.code;
  if (code === "auth/requires-recent-login") return "For safety, sign out and back in, then try again.";
  if (code === "auth/operation-not-allowed" || code === "auth/unsupported-first-factor")
    return "Two-step verification isn't switched on for this project yet. In the Firebase console: Authentication → Sign-in method → Multi-factor authentication → enable it and allow authenticator apps (TOTP). It needs the Identity Platform upgrade.";
  if (code === "auth/invalid-verification-code") return "That code is wrong or has expired. Use the current one from your app.";
  return e instanceof Error ? e.message : "Something went wrong.";
}

function Enroll({ onDone }: { onDone: () => void }) {
  const [secret, setSecret] = useState<TotpSecret | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    const user = auth.currentUser;
    if (!user) return;
    setBusy(true);
    setError(null);
    try {
      const session = await multiFactor(user).getSession();
      const s = await TotpMultiFactorGenerator.generateSecret(session);
      setSecret(s);
      setQr(await QRCode.toDataURL(s.generateQrCodeUrl(user.email || "admin", "Sosika Admin"), { margin: 1, width: 192 }));
    } catch (e) {
      setError(mfaError(e));
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    const user = auth.currentUser;
    if (!user || !secret) return;
    setBusy(true);
    setError(null);
    try {
      await multiFactor(user).enroll(TotpMultiFactorGenerator.assertionForEnrollment(secret, code.trim()), "Authenticator app");
      notify.success("Authenticator app added", "Signing you out so you can sign in with your code.");
      // The current session predates the second factor: a fresh sign-in is what proves it works.
      setTimeout(() => signOut(auth).then(onDone), 1500);
    } catch (e) {
      setError(mfaError(e));
    } finally {
      setBusy(false);
    }
  };

  if (!secret)
    return (
      <div className="space-y-3">
        <p className="text-sm text-content-secondary">Use an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, 1Password, Authy…). Each time you sign in you'll enter a 6-digit code from it.</p>
        <Button variant="primary" onClick={start} loading={busy}>
          Set up an authenticator app
        </Button>
        {error && <p className="text-sm text-danger-ink">{error}</p>}
      </div>
    );

  return (
    <div className="space-y-4">
      <ol className="list-decimal space-y-1 pl-5 text-sm text-content-secondary">
        <li>Scan this code with your authenticator app, or type the key in by hand.</li>
        <li>Enter the 6-digit code it shows, to confirm.</li>
      </ol>
      <div className="flex flex-wrap items-start gap-4">
        {qr && <img src={qr} alt="QR code to add Sosika Admin to your authenticator app" width={192} height={192} className="rounded-lg border border-edge-2 bg-white p-1" />}
        <div className="min-w-0 space-y-3">
          <Field label="Key (if you can't scan)">
            <code className="block break-all rounded-md border border-edge-2 bg-surface-1 px-2 py-1.5 font-mono text-xs text-content">{secret.secretKey}</code>
          </Field>
          <Field label="6-digit code" htmlFor="totp-code">
            <Input id="totp-code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="123456" className="max-w-[10rem] font-mono tracking-widest" />
          </Field>
          <Button variant="primary" onClick={verify} loading={busy} disabled={code.length !== 6}>
            Verify and add
          </Button>
        </div>
      </div>
      {error && <p className="text-sm text-danger-ink">{error}</p>}
    </div>
  );
}

export default function SecuritySection() {
  const { role, mfaEnforced, secondFactor, refresh } = useAdminSession();
  const [enrolled, setEnrolled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const u = auth.currentUser;
    setEnrolled(u ? multiFactor(u).enrolledFactors.length > 0 : null);
  }, [secondFactor, mfaEnforced]);

  const enforce = async () => {
    setBusy(true);
    try {
      await adminRequireMfa();
      await auth.currentUser?.getIdToken(true); // pick up the new claim
      await refresh();
      notify.success("Two-step verification is now required", "Every future sign-in needs your code.");
    } catch (e) {
      notify.error("Couldn't turn it on", e);
    } finally {
      setBusy(false);
    }
  };

  const status = mfaEnforced ? { tone: "success" as const, label: "Required" } : enrolled ? { tone: "warning" as const, label: "Set up, not yet required" } : { tone: "danger" as const, label: "Off" };

  return (
    <>
      <PageHeader title="Security" description="Your access level and two-step verification for this console." />

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <PanelHeader title="Your access" description="What you can do here. Roles are set by an owner outside the console." />
          <PanelBody className="space-y-3">
            <p className="flex items-center gap-2 text-sm text-content">
              You are <Badge tone={role === "owner" ? "accent" : "neutral"}>{ROLE_LABEL[role]}</Badge>
            </p>
            <ul className="space-y-2">
              {ROLES.map((r) => (
                <li key={r} className={`rounded-lg border px-3 py-2 text-sm ${r === role ? "border-sosika-cyan/40 bg-sosika-cyan/5" : "border-edge-2"}`}>
                  <span className="font-medium text-content">{ROLE_LABEL[r]}</span>
                  <span className="block text-xs text-content-muted">{ROLE_SUMMARY[r]}</span>
                </li>
              ))}
            </ul>
          </PanelBody>
        </Panel>

        <Panel>
          <PanelHeader title="Two-step verification" description="A code from your phone on top of your password, so a stolen password alone can't open the console." actions={<Badge tone={status.tone}>{status.label}</Badge>} />
          <PanelBody className="space-y-4">
            {mfaEnforced ? (
              <div className="flex items-start gap-2 text-sm text-content-secondary">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-ink" />
                <span>It's mandatory for your account: a sign-in without your code gets no access here or to the database. Turning it off isn't possible from the console, so a stolen session can't do it; an owner does it with the admin script.</span>
              </div>
            ) : enrolled === false ? (
              <Enroll onDone={() => setEnrolled(true)} />
            ) : secondFactor ? (
              <div className="space-y-3">
                <div className="flex items-start gap-2 text-sm text-content-secondary">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-ink" />
                  <span>You signed in with your code, so it works. One more step: make it mandatory, so signing in without it stops working.</span>
                </div>
                <Button variant="primary" onClick={enforce} loading={busy}>
                  Make it mandatory for my account
                </Button>
              </div>
            ) : (
              <div className="flex items-start gap-2 text-sm text-content-secondary">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-ink" />
                <span>An authenticator app is set up, but this session didn't use it. Sign out and back in with your code, then come back here to make it mandatory.</span>
              </div>
            )}
            <DetailList items={[{ label: "Authenticator app", value: enrolled === null ? "…" : enrolled ? "Set up" : "Not set up" }, { label: "This session used it", value: secondFactor ? "Yes" : "No" }]} />
          </PanelBody>
        </Panel>
      </div>
    </>
  );
}
