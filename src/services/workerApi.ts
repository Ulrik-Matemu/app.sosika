/**
 * Client for the Cloudflare Worker that replaced Firebase Cloud Functions
 * (see workers/). httpsCallable used to attach the caller's Firebase ID
 * token automatically; a plain fetch doesn't, so `auth: true` callers pull
 * it from the signed-in `auth` instance (src/firebase.ts) themselves.
 */
import { auth } from "../firebase";
import type { DayMetricsDoc } from "../components/admin/data/metrics";

const WORKER_BASE_URL = import.meta.env.VITE_WORKER_API_URL as string;

interface WorkerErrorBody {
  error?: string;
  message?: string;
}

export async function callWorker<T>(path: string, body: unknown, opts?: { auth?: boolean }): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };

  if (opts?.auth) {
    const user = auth.currentUser;
    if (!user) throw new Error("Not signed in.");
    headers.Authorization = `Bearer ${await user.getIdToken()}`;
  }

  const resp = await fetch(`${WORKER_BASE_URL}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body ?? {}),
  });

  const json = (await resp.json().catch(() => ({}))) as WorkerErrorBody & T;
  if (!resp.ok) {
    throw new Error(json?.message || json?.error || `Request to ${path} failed (${resp.status})`);
  }
  return json as T;
}

export function verifyVendorSubscription(data: { purchaseToken: string; sku: string }) {
  return callWorker<{ success: boolean; message?: string }>("/verifyVendorSubscription", data, { auth: true });
}

export function sendNotification(data: {
  title: string;
  body: string;
  icon?: string;
  url?: string;
  targetType: "all" | "user" | "topic" | "phone";
  targetValue?: string;
}) {
  return callWorker<{ success: boolean; successCount: number; failureCount: number; message: string }>(
    "/sendNotification",
    data,
    { auth: true }
  );
}

export function adminCreditWallet(data: { phone: string; amount: number; description?: string; type?: string }) {
  return callWorker<{ success: boolean; phone: string; balance: number }>("/adminCreditWallet", data, { auth: true });
}

export function triggerDailyRecipeGeneration(resetQuota = false) {
  return callWorker<{ success: boolean; message: string; details?: unknown }>(
    "/triggerDailyRecipeGeneration",
    { resetQuota },
    { auth: true }
  );
}

// ---------------------------------------------------------------------------
// Customer order notifications & reads (workers/src/routes/orderNotifications.ts,
// customerReads.ts). The server composes every SMS; the client only names the
// order. There is no endpoint that relays client-written SMS text any more.
// ---------------------------------------------------------------------------

/** Ask the server to send the "order placed" SMS (ops, customer, SMS-enabled vendors). Idempotent per order. */
export function notifyOrderPlaced(orderId: string) {
  return callWorker<{ success: boolean; sent: number; reason?: string }>("/orderPlaced", { orderId });
}

/** The 4-digit handover code, revealed only to the device that placed the order. */
export function getDeliveryCode(orderId: string, customerKey: string) {
  return callWorker<{ success: boolean; code: string | null }>("/orderDeliveryCode", { orderId, customerKey });
}

/** SMS the handover code to the phone on the order (rate-limited server-side). */
export function requestDeliveryCodeSms(orderId: string) {
  return callWorker<{ success: boolean; reason?: string }>("/sendDeliveryCodeSms", { orderId });
}

export function fetchWalletTransactions(phone: string) {
  return callWorker<{ success: boolean; transactions: Record<string, unknown>[] }>("/walletTransactions", { phone });
}

/** `${orderId}_${menuItemId}` keys that already have a photo submission. */
export function fetchPhotoSubmissionStatus(orderIds: string[]) {
  return callWorker<{ success: boolean; submitted: string[] }>("/photoSubmissionStatus", { orderIds });
}

export function semanticSearchMenuItems(data: { query: string; candidateItemIds: string[] }) {
  return callWorker<{ degraded: boolean; reason?: string; ranked: { id: string; score: number }[] }>(
    "/semanticSearchMenuItems",
    data
  );
}

export function notifyPhotoApproved(submissionId: string) {
  return callWorker<{ success: boolean; credited: boolean; reason?: string; balance?: number }>(
    "/notifyPhotoApproved",
    { submissionId },
    { auth: true }
  );
}

export function rollupReview(reviewId: string) {
  return callWorker<{ success: boolean; rolledUp: boolean; reason?: string }>("/rollupReview", { reviewId });
}

export function triggerReembed(itemId: string) {
  return callWorker<{ success: boolean; embedded: boolean; reason?: string }>(
    "/reembedMenuItem",
    { itemId },
    { auth: true }
  );
}

export type VendorOrderTarget = "preparing" | "declined" | "ready_for_pickup";
export type DeclineReason = "sold_out" | "closed" | "other";

/**
 * Vendor dashboard accept / decline / ready. The server checks the move
 * (workers/src/lib/orderMachine.ts), writes it, and tells the customer.
 */
export function transitionOrder(data: { orderId: string; to: VendorOrderTarget; prepMinutes?: number; reason?: DeclineReason }) {
  return callWorker<{ success: boolean; status: string; readyBy: string | null }>("/transitionOrder", data, { auth: true });
}

export function notifyOrderStatus(orderId: string) {
  return callWorker<{ success: boolean; notified: boolean; reason?: string; devicesReached?: number; devicesFailed?: number }>(
    "/notifyOrderStatus",
    { orderId },
    { auth: true }
  );
}

// ---------------------------------------------------------------------------
// Admin console (needs the `admin` custom claim; see workers/src/routes/admin.ts)
// ---------------------------------------------------------------------------

export type AdminOrderTarget = VendorOrderTarget | "out_for_delivery" | "delivered" | "cancelled";

/** Admin status change through the server state machine (audited in order_events). */
export function adminTransitionOrder(data: { orderId: string; to: AdminOrderTarget; prepMinutes?: number; reason?: string }) {
  return callWorker<{ success: boolean; status: string; readyBy: string | null }>("/transitionOrder", data, { auth: true });
}


export function adminMetricsToday(fresh = false) {
  return callWorker<{ metrics: DayMetricsDoc; cached: boolean }>("/admin/metrics/today", { fresh }, { auth: true });
}

export interface WebReport {
  configured: boolean;
  days?: number;
  fetchedAt?: string;
  errors?: Record<string, string>;
  widgets?: Record<string, Record<string, unknown>[] | null>;
}
export function adminWebReport(days: number, fresh = false) {
  return callWorker<WebReport>("/admin/web", { days, fresh }, { auth: true });
}

export function adminSmsBalance() {
  return callWorker<{ ok: boolean; balance: number | null; raw: string; error?: string }>("/admin/smsBalance", {}, { auth: true });
}

export function adminRebuildMetrics(day: string) {
  return callWorker<{ day: string; orders: number; sms: number; links: number }>("/admin/rebuildMetrics", { day }, { auth: true });
}

export interface AdminStatus {
  smsConfigured: boolean;
  deliveryReportsConfigured: boolean;
  posthogConfigured: boolean;
  posthogUrl: string | null;
  smsSenderId: string | null;
  project: string;
}
export function adminStatus() {
  return callWorker<AdminStatus>("/admin/status", {}, { auth: true });
}

export function adminUpdateSettings(data: {
  vendorLinksEnabled?: boolean;
  orderTimeouts?: { remindMin: number; alertOpsMin: number; expireMin: number };
  smsBalanceMin?: number;
}) {
  return callWorker<{ success: boolean; changed: string[] }>("/admin/settings", data, { auth: true });
}

/** Approve/suspend or open/close a vendor. Audited server-side; vendors can't write these fields themselves. */
export function adminUpdateVendor(vendorId: string, change: { approved?: boolean; open?: boolean }) {
  return callWorker<{ success: boolean; before: { approved: boolean; open: boolean }; after: { approved: boolean; open: boolean } }>(
    "/admin/vendors/update",
    { vendorId, ...change },
    { auth: true }
  );
}

// ---- SMS control plane (workers/src/routes/adminSms.ts) ----

export type SmsRole = "customer" | "vendor" | "ops" | "rider";
export interface SmsCatalogEntry {
  id: string;
  event: string;
  role: SmsRole;
  label: string;
  trigger: string;
  key: string;
  vars: { name: string; hint: string; sample: string }[];
  required: string[];
  default: string;
  defaultEnabled: boolean;
  wired: boolean;
  targetSegments: number;
}
export interface SmsConfigData {
  paused: boolean;
  dryRun: boolean;
  routes: Record<string, boolean>;
  templates: Record<string, string>;
  opsPhones: string[];
  vendorOverrides: Record<string, { mute?: boolean; phone?: string }>;
  caps: { customer: number; admin: number; vendor: number; rider: number };
  extraReminders: number[];
  limits: { placedMaxAgeMin: number; deliveryCodeMax: number; deliveryCodeGapMin: number };
}
export interface SmsControlState {
  catalog: SmsCatalogEntry[];
  config: SmsConfigData;
  defaults: { caps: SmsConfigData["caps"]; limits: SmsConfigData["limits"] };
  timeouts: { remindMin: number; alertOpsMin: number; expireMin: number };
  linksEnabled: boolean;
  smsConfigured: boolean;
}
export interface SmsTemplateCheck {
  ok: boolean;
  errors: string[];
  warnings: string[];
  segments: number;
  preview: string;
}
export function adminSmsConfig() {
  return callWorker<SmsControlState>("/admin/sms/config", {}, { auth: true });
}
export function adminSmsSave(config: SmsConfigData) {
  return callWorker<{ success: boolean; config: SmsConfigData; changed: { routes: string[]; templates: string[]; other: string[] } }>("/admin/sms/save", { config }, { auth: true });
}
export function adminSmsPreview(id: string, template: string) {
  return callWorker<SmsTemplateCheck>("/admin/sms/preview", { id, template }, { auth: true });
}
export function adminSmsTest(id: string, to: string, template?: string) {
  return callWorker<{ success: boolean; reason?: string; error?: string | null; preview: string }>("/admin/sms/test", { id, to, template }, { auth: true });
}

// ---- Account management (workers/src/routes/adminAccounts.ts) ----

export type AccountType = "customer" | "vendor" | "rider";
export type CreateAccountInput =
  | { type: "customer"; displayName: string; phone: string; email?: string }
  | { type: "vendor"; vendorId: string; email: string; password: string; ownerName?: string; phone?: string }
  | { type: "rider"; fullName: string; phone: string; pin: string };

export function adminCreateAccount(input: CreateAccountInput) {
  return callWorker<{ success: boolean; uid: string }>("/admin/accounts/create", input, { auth: true });
}
/** A short-lived token to sign in as a user in a new tab (see src/lib/impersonation.ts). Audited server-side. */
export function adminImpersonate(uid: string, reason: string) {
  return callWorker<{ token: string; tokenExpiresIn: number; sessionSeconds: number; target: { uid: string; name: string; email: string | null; phone: string | null } }>(
    "/admin/users/impersonate",
    { uid, reason },
    { auth: true }
  );
}
export function adminUpdateAccount(type: AccountType, uid: string, patch: Record<string, string>) {
  return callWorker<{ success: boolean; before: Record<string, unknown>; after: Record<string, unknown> }>("/admin/accounts/update", { type, uid, patch }, { auth: true });
}
export function adminResetCredential(type: AccountType, uid: string, secret: string) {
  return callWorker<{ success: boolean }>("/admin/accounts/resetCredential", { type, uid, secret }, { auth: true });
}

/** Makes two-step verification mandatory for the signed-in admin's own account (needs a session that used the second factor). */
export function adminRequireMfa() {
  return callWorker<{ success: boolean; alreadyOn: boolean }>("/admin/security/requireMfa", {}, { auth: true });
}

// ---- Activity (workers/src/routes/adminActivity.ts) ----

export interface SeenInfo {
  activeAt: string | null;
  signInAt: string | null;
  presenceAt: string | null;
  lastMs: number | null;
}
export interface TimelineEvent {
  at: string;
  kind: "order" | "status" | "sms" | "link" | "audit" | "review" | "wallet";
  title: string;
  detail?: string;
}
export interface AttentionItem {
  id: string;
  kind: "rider_waiting" | "vendor_dormant" | "vendor_expiring" | "orders_failing";
  severity: "high" | "medium" | "low";
  type: "vendor" | "rider" | "customer";
  title: string;
  detail: string;
  query: string;
}
export interface ActivityOverview {
  generatedAt: string;
  vendors: { id: string; name: string; approved: boolean; hasLogin: boolean; lastSeenAt: string | null; orders30: number; expired30: number }[];
  riders: { id: string; name: string; status: string; suspended: boolean; submittedAt: string | null; lastSeenAt: string | null }[];
  attention: AttentionItem[];
}
export function adminLastSeen(uids: string[]) {
  return callWorker<{ seen: Record<string, SeenInfo> }>("/admin/activity/lastSeen", { uids }, { auth: true });
}
export function adminAccountActivity(type: AccountType, uid: string) {
  return callWorker<{ seen: Omit<SeenInfo, "lastMs">; account: { createdAt: string | null; disabled: boolean } | null; lastPath: string | null; events: TimelineEvent[] }>("/admin/accounts/activity", { type, uid }, { auth: true });
}
export function adminActivityOverview() {
  return callWorker<ActivityOverview>("/admin/activity/overview", {}, { auth: true });
}

// ---- Rider review (workers/src/routes/adminRiders.ts) ----

export type RiderReviewAction = "approve" | "reject" | "needs_resubmission" | "suspend" | "unsuspend";
export interface RiderDocuments {
  vehicleType: string | null;
  plateNumber: string | null;
  /** Masked (•••• 1234) unless it was requested with reveal. */
  nidaNumber: string | null;
  resubmissionCount: number;
  lastSubmittedAt: unknown;
  images: { key: string; label: string; url: string }[];
}
export interface RiderReviewEvent {
  id: string;
  action: string;
  note: string;
  by: string | null;
  at: unknown;
}
export function adminRiderDocuments(uid: string, reveal = false) {
  return callWorker<{ documents: RiderDocuments | null; history: RiderReviewEvent[]; reviewNotes: string | null; suspensionReason: string | null }>(
    "/admin/riders/documents",
    { uid, reveal },
    { auth: true }
  );
}
export function adminReviewRider(uid: string, action: RiderReviewAction, note: string) {
  return callWorker<{ success: boolean; told: { sms: boolean; push: boolean } }>("/admin/riders/review", { uid, action, note }, { auth: true });
}

export function adminResendVendorSms(orderId: string) {
  return callWorker<{ success: boolean; sent?: number; reason?: string }>("/admin/resendVendorSms", { orderId }, { auth: true });
}

export interface AdminAuthUser {
  uid: string;
  email: string | null;
  phoneNumber: string | null;
  displayName: string | null;
  providers: string[];
  disabled: boolean;
  createdAt: string | null;
  lastSignInAt: string | null;
  lastActiveAt: string | null;
  admin: boolean;
}
export function adminLookupUser(uid: string) {
  return callWorker<{ user: AdminAuthUser }>("/admin/users/lookup", { uid }, { auth: true });
}
export function adminSetUserDisabled(uid: string, disabled: boolean) {
  return callWorker<{ success: boolean; disabled: boolean }>("/admin/users/setDisabled", { uid, disabled }, { auth: true });
}
export function adminRevokeUserSessions(uid: string) {
  return callWorker<{ success: boolean }>("/admin/users/revokeSessions", { uid }, { auth: true });
}
