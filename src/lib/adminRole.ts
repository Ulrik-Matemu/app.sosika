/**
 * Admin roles in the console. Mirrors workers/src/lib/roles.ts, which is what
 * actually enforces them (the Worker and firestore.rules); this only decides what
 * the console shows, so a role never sees a button that would be refused.
 */
export type AdminRole = "owner" | "support" | "viewer";

const RANK: Record<AdminRole, number> = { viewer: 0, support: 1, owner: 2 };

/** An admin with no `adminRole` claim is an owner (every admin from before roles existed). */
export function roleFromClaims(claims: Record<string, unknown>): AdminRole {
  const r = claims.adminRole;
  if (r === undefined || r === null) return "owner";
  return r === "owner" || r === "support" || r === "viewer" ? r : "viewer";
}

export const atLeast = (role: AdminRole, min: AdminRole) => RANK[role] >= RANK[min];

export const ROLE_LABEL: Record<AdminRole, string> = { owner: "Owner", support: "Support", viewer: "Viewer" };

export const ROLE_SUMMARY: Record<AdminRole, string> = {
  owner: "Everything: settings, SMS, pricing, accounts, log-in-as, money.",
  support: "Look at everything and handle problems: move orders, re-send a vendor SMS, review riders, block or sign out an account.",
  viewer: "Look at everything, change nothing.",
};

/** What each kind of action needs. */
export type Capability = "orders" | "riders" | "reveal" | "block" | "accountsWrite" | "settingsWrite";
const NEEDS: Record<Capability, AdminRole> = {
  orders: "support",
  riders: "support",
  reveal: "support",
  block: "support",
  accountsWrite: "owner", // edit details, create, reset sign-in, log in as
  settingsWrite: "owner", // SMS config, order settings, vendor approval
};
export const can = (role: AdminRole, cap: Capability) => atLeast(role, NEEDS[cap]);
