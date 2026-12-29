/**
 * Admin roles. An admin account carries the `admin` custom claim (granted out of
 * band with scripts/set-admin-claim.mjs) and an `adminRole` claim:
 *
 *   owner    everything. An admin with no adminRole claim is an owner, so nobody
 *            who is an admin today loses access.
 *   support  look at everything, and handle day-to-day problems: move orders,
 *            re-send a vendor SMS, review riders, block / sign out an account.
 *   viewer   look at everything, change nothing.
 *
 * Anything else in the claim counts as viewer (fail safe). The Worker checks
 * the role on every admin route (deny by default: a route not listed below is
 * owner-only), firestore.rules lets only owners write, and the console hides
 * what a role can't use. The console's table (src/lib/adminRole.ts) mirrors this.
 */
export type AdminRole = "owner" | "support" | "viewer";

const RANK: Record<AdminRole, number> = { viewer: 0, support: 1, owner: 2 };

export function roleFromClaims(claims: Record<string, unknown>): AdminRole {
  const r = claims.adminRole;
  if (r === undefined || r === null) return "owner";
  return r === "owner" || r === "support" || r === "viewer" ? r : "viewer";
}

export const atLeast = (role: AdminRole, min: AdminRole) => RANK[role] >= RANK[min];

/** Lowest role allowed on each /admin route. Unlisted routes need an owner. */
export const ROUTE_MIN_ROLE: Record<string, AdminRole> = {
  // read-only
  "/admin/metrics/today": "viewer",
  "/admin/web": "viewer",
  "/admin/smsBalance": "viewer",
  "/admin/status": "viewer",
  "/admin/users/lookup": "viewer",
  "/admin/sms/config": "viewer",
  "/admin/sms/preview": "viewer",
  "/admin/accounts/activity": "viewer",
  "/admin/activity/lastSeen": "viewer",
  "/admin/activity/overview": "viewer",
  "/admin/riders/documents": "viewer", // revealing the NIDA number needs support (checked in the route)
  "/admin/security/requireMfa": "viewer", // your own account only
  "/admin/delivery/pricing-status": "viewer",
  // counts only for viewers; the route adds names and phones for support and owners
  "/admin/delivery/interest-overview": "viewer",
  "/admin/delivery/rider-interest-overview": "viewer",
  // day-to-day support
  "/admin/resendVendorSms": "support",
  "/admin/users/setDisabled": "support",
  "/admin/users/revokeSessions": "support",
  "/admin/riders/review": "support",
};

export const minRoleFor = (path: string): AdminRole => ROUTE_MIN_ROLE[path] ?? "owner";
