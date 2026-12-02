import { useEffect, useState } from "react";
import { onIdTokenChanged, signOut, type User } from "firebase/auth";
import { auth } from "../../firebase";
import { Loader2 } from "lucide-react";
import AdminLogin from "./AdminLogin";
import { AdminSessionContext, type AdminSession } from "./adminSession";
import { roleFromClaims } from "../../lib/adminRole";

interface AdminAuthGuardProps {
  children: (props: { logout: () => Promise<void> }) => React.ReactNode;
}

/**
 * Gates admin-only UI behind a real Firebase session carrying the `admin`
 * custom claim (set out-of-band via a firebase-admin script — never in
 * client code). Replaces the old client-side username/password compare,
 * which could never produce a `request.auth` for Firestore/Functions rules
 * to check against.
 */
export default function AdminAuthGuard({ children }: AdminAuthGuardProps) {
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Omit<AdminSession, "refresh"> | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const read = async (u: User, force = false) => {
    const t = await u.getIdTokenResult(force);
    const claims = t.claims as Record<string, unknown>;
    const secondFactor = typeof (claims.firebase as { sign_in_second_factor?: unknown } | undefined)?.sign_in_second_factor === "string";
    if (claims.admin !== true) return null;
    return { role: roleFromClaims(claims), mfaEnforced: claims.mfa === true, secondFactor } as Omit<AdminSession, "refresh">;
  };

  useEffect(() => {
    // onIdTokenChanged (not onAuthStateChanged) so a claim added after sign-in
    // is picked up on the next token refresh without requiring a re-login.
    const unsubscribe = onIdTokenChanged(auth, async (currentUser) => {
      setUser(currentUser);
      if (currentUser) {
        try {
          const s = await read(currentUser);
          if (s && s.mfaEnforced && !s.secondFactor) {
            // Two-step verification is mandatory for this account and this session skipped it: no console.
            setNotice("Two-step verification is required for this account. Sign in again and enter your authenticator code.");
            setSession(null);
            await signOut(auth);
            return;
          }
          setSession(s);
          if (s) setNotice(null);
        } catch {
          setSession(null);
        }
      } else {
        setSession(null);
      }
      setLoading(false);
    });

    return () => unsubscribe();
  }, []);

  const refresh = async () => {
    if (!auth.currentUser) return;
    const fresh = await read(auth.currentUser, true);
    if (fresh) setSession(fresh);
  };

  const logout = async () => {
    await signOut(auth);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-ground text-content flex flex-col items-center justify-center gap-3 font-sans">
        <Loader2 className="w-8 h-8 text-accent-ink animate-spin" />
        <span className="text-xs text-content-muted tracking-wider">Verifying admin session...</span>
      </div>
    );
  }

  if (!user || !session) {
    return <AdminLogin notice={notice} />;
  }

  return <AdminSessionContext.Provider value={{ ...session, refresh }}>{children({ logout })}</AdminSessionContext.Provider>;
}
