import type { Env } from "./env";
import { firestoreServiceAccount } from "./env";
import { FirestoreClient } from "./firestoreRest";

export function dbFor(env: Env): FirestoreClient {
  // Local dev only: `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080` in workers/.dev.vars
  // runs the Worker against the Firestore emulator, no credentials needed.
  if (env.FIRESTORE_EMULATOR_HOST) return new FirestoreClient(env.FIREBASE_PROJECT_ID, null, env.FIRESTORE_EMULATOR_HOST);
  return new FirestoreClient(env.FIREBASE_PROJECT_ID, firestoreServiceAccount(env));
}
