import { useEffect, useState } from "react";
import { signInWithCustomToken } from "firebase/auth";
import { Loader2 } from "lucide-react";
import { auth, customerAuth } from "../firebase";
import { endImpersonation, startImpersonation, type ImpersonatedType } from "../lib/impersonation";

const DESTINATION: Record<ImpersonatedType, string> = { customer: "/", vendor: "/vendor-dashboard", rider: "/" };

/**
 * Landing page for the admin console's "Log in as". The one-time token arrives
 * in the URL fragment; it's removed from the address bar and history straight
 * away, redeemed here, and the tab then reloads into the user's app (a reload so
 * every module starts in impersonation mode: see src/firebase.ts).
 */
export default function ImpersonatePage() {
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const p = new URLSearchParams(window.location.hash.slice(1));
    window.history.replaceState(null, "", window.location.pathname);
    const token = p.get("token");
    const type = p.get("type") as ImpersonatedType | null;
    const uid = p.get("uid");
    const sessionSeconds = Number(p.get("session")) || 3600;
    if (!token || !uid || !type || !(type in DESTINATION)) {
      setError("This link isn't valid. Start again from Admin → Accounts.");
      return;
    }
    startImpersonation({ uid, name: p.get("name") || uid, type, startedAt: Date.now(), sessionSeconds });
    signInWithCustomToken(type === "customer" ? customerAuth : auth, token)
      .then(() => window.location.replace(DESTINATION[type]))
      .catch((e) => {
        endImpersonation();
        setError(e instanceof Error && /expired|invalid/i.test(e.message) ? "That link has expired. Start again from Admin → Accounts." : "Couldn't sign in as that user.");
      });
  }, []);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#0a0a0b] px-6 text-center text-white">
      {error ? (
        <>
          <p className="max-w-sm text-sm text-red-300">{error}</p>
          <button type="button" className="rounded-lg border border-white/20 px-3 py-1.5 text-sm" onClick={() => window.close()}>
            Close this tab
          </button>
        </>
      ) : (
        <>
          <Loader2 className="h-8 w-8 animate-spin text-[#00bfff]" />
          <span className="text-xs tracking-wider text-zinc-400">Signing in…</span>
        </>
      )}
    </div>
  );
}
