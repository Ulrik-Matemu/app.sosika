import type { Env } from "./env";
import { firestoreServiceAccount } from "./env";
import { FirestoreClient } from "./firestoreRest";

export function dbFor(env: Env): FirestoreClient {
  return new FirestoreClient(env.FIREBASE_PROJECT_ID, firestoreServiceAccount(env));
}
