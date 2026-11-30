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
  PLAY_SERVICE_ACCOUNT_KEY: string;
  FIRESTORE_SERVICE_ACCOUNT_KEY: string;
  /** Comma-separated CORS allowlist; empty = any origin. See lib/cors.ts. */
  ALLOWED_ORIGINS?: string;
  /** Base URL for links in SMS (vendor order links). Prod: https://app.sosika.co.tz (Netlify proxies /v/* here). */
  PUBLIC_APP_URL?: string;
  /** Local dev only (workers/.dev.vars): "127.0.0.1:8080" to use the Firestore emulator. Never set in production. */
  FIRESTORE_EMULATOR_HOST?: string;
  /** Rate limiters ([[ratelimits]] in wrangler.toml). Optional so tests run without them. */
  RL_EXPENSIVE?: RateLimitBinding;
  RL_NOTIFY?: RateLimitBinding;
}

export function firestoreServiceAccount(env: Env): ServiceAccount {
  return JSON.parse(env.FIRESTORE_SERVICE_ACCOUNT_KEY) as ServiceAccount;
}

export function playServiceAccount(env: Env): ServiceAccount {
  return JSON.parse(env.PLAY_SERVICE_ACCOUNT_KEY) as ServiceAccount;
}

export interface Variables {
  user?: { uid: string; admin: boolean; email?: string };
}
