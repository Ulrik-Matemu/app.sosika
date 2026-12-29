import { initializeApp } from "firebase/app";
import { getMessaging, getToken, onMessage } from "firebase/messaging";
import { getAuth, initializeAuth, browserSessionPersistence, GoogleAuthProvider, connectAuthEmulator } from "firebase/auth";
import { impersonationBoot } from "./lib/impersonation";
import { getAnalytics, logEvent as sendEvent, type Analytics } from "firebase/analytics";
import { scrub } from "./lib/analyticsPrivacy";
import { installGaPrivacy } from "./lib/gaPrivacy";
import { getFirestore, connectFirestoreEmulator } from "firebase/firestore";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID
  };

import { getStorage, connectStorageEmulator } from "firebase/storage";

const app = initializeApp(firebaseConfig);

/*
 * Customer auth runs on its own Firebase app instance.
 *
 * Admin (email + an `admin` custom claim) and vendor (email + verification)
 * both sign in against `auth` below. With a single shared instance, a customer
 * verifying their phone on the same browser replaced that session and bounced
 * the admin or vendor out of their guard. A second named app gives customers an
 * independent session; nothing server-side reads the customer token, because
 * the customer-facing callables are unauthenticated by design.
 */
const customerApp = initializeApp(firebaseConfig, "customer");
const messaging = getMessaging(app);
// Before getAnalytics: see src/lib/gaPrivacy.ts.
installGaPrivacy(firebaseConfig.measurementId);
const analytics = getAnalytics(app);
/** Every custom event goes through the privacy filter. Don't import logEvent from "firebase/analytics". */
const logEvent = (a: Analytics, name: string, params?: Record<string, unknown>) => sendEvent(a, name, params && scrub(params));
// In a "log in as" tab (src/lib/impersonation.ts) both instances keep their
// session in this tab's sessionStorage, so signing in as a user can't replace
// the admin's own session in the browser's shared storage.
const makeAuth = (a: typeof app) => (impersonationBoot() ? initializeAuth(a, { persistence: browserSessionPersistence }) : getAuth(a));
const auth = makeAuth(app);
const customerAuth = makeAuth(customerApp);
const provider = new GoogleAuthProvider();
const db = getFirestore(app);
// Firestore authenticates with the auth instance of the app it belongs to, so
// writes that must carry the customer's phone-auth token (fcm_tokens with a
// verifiedPhone) go through the customer app.
const customerDb = getFirestore(customerApp);
const storage = getStorage(app);

// `npm run dev:emulators` (VITE_USE_EMULATORS=1): talk to the local Auth,
// Firestore and Storage emulators instead of a real project. Never set in a
// production build.
if (import.meta.env.VITE_USE_EMULATORS === "1") {
  const host = "127.0.0.1";
  connectAuthEmulator(auth, `http://${host}:9099`, { disableWarnings: true });
  connectAuthEmulator(customerAuth, `http://${host}:9099`, { disableWarnings: true });
  connectFirestoreEmulator(db, host, 8080);
  connectFirestoreEmulator(customerDb, host, 8080);
  connectStorageEmulator(storage, host, 9199);
}

export const onMessageListener = () =>
  new Promise((resolve) => {
    const messaging = getMessaging();
    onMessage(messaging, (payload) => {
      
      // Optional: Show browser notification
      if (Notification.permission === 'granted') {
        new Notification(payload.notification?.title || 'New Notification', {
          body: payload.notification?.body || '',
          icon: payload.notification?.icon || undefined
        });
      }
      
      resolve(payload);
    });
  });

export { messaging, getToken, onMessage, auth, customerAuth, provider, analytics, logEvent, db, customerDb, storage };

