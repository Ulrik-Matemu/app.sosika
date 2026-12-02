import { createContext, useContext } from "react";
import type { AdminRole } from "../../lib/adminRole";

/** What the console knows about the signed-in admin's session (from their ID token's claims). */
export interface AdminSession {
  role: AdminRole;
  /** Two-step verification is mandatory for this account (the `mfa` claim). */
  mfaEnforced: boolean;
  /** This session signed in with a second factor. */
  secondFactor: boolean;
  /** Re-reads the token (after enrolling or turning enforcement on). */
  refresh: () => Promise<void>;
}

export const AdminSessionContext = createContext<AdminSession>({ role: "viewer", mfaEnforced: false, secondFactor: false, refresh: async () => {} });

export const useAdminSession = () => useContext(AdminSessionContext);
