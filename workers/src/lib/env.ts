import type { ServiceAccount } from "./firestoreRest";
import type { RateLimitBinding } from "./rateLimit";

export interface Env {
  FIREBASE_PROJECT_ID: string;
  ANDROID_PACKAGE_NAME: string;
  GEMINI_API_KEY: string;
  /** SendAfrica API key (secret). Empty = SMS are logged, never sent (lib/sms.ts). */
  SENDAFRICA_API_KEY: string;
  /** Approved SendAfrica sender ID, e.g. "SOSIKA". Empty = SendAfrica's default sender. */
  SMS_SENDER_ID?: string;
  /** Secret SendAfrica shows when you register the delivery-report webhook (routes/smsWebhook.ts). */
  SENDAFRICA_WEBHOOK_SECRET?: string;
  /** PostHog personal API key (query:read) for the admin Web page (lib/posthogQuery.ts). */
  POSTHOG_PERSONAL_API_KEY?: string;
  /** PostHog project id (number in the PostHog URL). */
  POSTHOG_PROJECT_ID?: string;
  /** PostHog app host for the query API: https://us.posthog.com or https://eu.posthog.com. */
  POSTHOG_HOST?: string;
  /** Cloudflare Turnstile secret. Without it the delivery forms refuse everything. */
  TURNSTILE_SECRET?: string;
  /** PostHog project API key for server events (lib/posthogCapture.ts). Empty = none sent. */
  POSTHOG_PROJECT_KEY?: string;
  /** PostHog ingestion host, if not https://us.i.posthog.com. */
  POSTHOG_INGEST_HOST?: string;
  PLAY_SERVICE_ACCOUNT_KEY: string;
  FIRESTORE_SERVICE_ACCOUNT_KEY: string;
  /** Comma-separated CORS allowlist; empty = any origin. See lib/cors.ts. */
  ALLOWED_ORIGINS?: string;
  /** Base URL for links in SMS (vendor order links). Prod: https://app.sosika.co.tz (Netlify proxies /v/* here). */
  PUBLIC_APP_URL?: string;
  /** Local dev only (workers/.dev.vars): "127.0.0.1:8080" to use the Firestore emulator. Never set in production. */
  FIRESTORE_EMULATOR_HOST?: string;
  /** Local dev only: "127.0.0.1:9099" to manage users in the Auth emulator (lib/authAdmin.ts). */
  FIREBASE_AUTH_EMULATOR_HOST?: string;
  /** Rate limiters ([[ratelimits]] in wrangler.toml). Optional so tests run without them. */
  RL_EXPENSIVE?: RateLimitBinding;
  RL_NOTIFY?: RateLimitBinding;
  RL_PUBLIC_READ?: RateLimitBinding;
}

export function firestoreServiceAccount(env: Env): ServiceAccount {
  return JSON.parse(env.FIRESTORE_SERVICE_ACCOUNT_KEY) as ServiceAccount;
}

export function playServiceAccount(env: Env): ServiceAccount {
  return JSON.parse(env.PLAY_SERVICE_ACCOUNT_KEY) as ServiceAccount;
}

export interface Variables {
  /** `imp` is the admin's uid when an admin is logged in as this user (lib/customToken.ts). */
  user?: { uid: string; admin: boolean; email?: string; imp?: string; impEmail?: string; role?: import("./roles").AdminRole; mfaMissing?: boolean; secondFactor?: boolean };
}
