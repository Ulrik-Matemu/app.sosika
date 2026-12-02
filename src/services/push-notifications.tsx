import { messaging, getToken, customerAuth, customerDb } from "../firebase";
import { doc, setDoc, serverTimestamp, deleteField } from "firebase/firestore";
import { isImpersonating } from "../lib/impersonation";

const VAPID_KEY = import.meta.env.VITE_FIREBASE_VAPID_KEY;

export const notificationsSupported = () =>
  typeof window !== "undefined" && "Notification" in window && "serviceWorker" in navigator;

/** What the browser currently allows, without prompting for anything. */
export const notificationPermission = (): NotificationPermission | "unsupported" =>
  notificationsSupported() ? Notification.permission : "unsupported";

/**
 * Register this device for push.
 *
 * `promptIfNeeded` exists because this used to call requestPermission() on app
 * load, before the user had any idea what Sosika was — the browser's own
 * guidance is to ask in response to a deliberate action, and a denied prompt is
 * effectively permanent. Settings passes true; the boot path passes false and
 * so only re-registers a device that already granted permission.
 */
export const initializeNotifications = async (
  userId: string,
  promptIfNeeded = false
): Promise<string | null> => {
  try {
    // An admin logged in as someone must never register their own browser for that person's pushes.
    if (isImpersonating()) return null;
    if (!notificationsSupported()) {
      console.warn("Push notifications not supported in this browser");
      return null;
    }

    if (Notification.permission === "denied") return null;
    if (Notification.permission !== "granted") {
      if (!promptIfNeeded) return null;
      const permission = await Notification.requestPermission();
      if (permission !== "granted") return null;
    }

    // Register service worker
    const registration = await navigator.serviceWorker.register("/firebase-messaging-sw.js");

    const token = await getToken(messaging, {
      vapidKey: VAPID_KEY,
      serviceWorkerRegistration: registration,
    });

    if (token) {
      await saveTokenToFirestore(userId, token);
      localStorage.setItem("fcmToken", token);
    }

    return token;
  } catch (error) {
    console.error("Error initializing notifications:", error);
    return null;
  }
};

/**
 * The phone identifier used everywhere else customer-facing state is keyed
 * (orders, wallet, free-delivery pass) — resolved the same way OrdersContext
 * does, so a device's fcm_tokens doc can be looked up by the same phone the
 * rest of the app already uses to find "this customer's" data.
 */
export const getActiveCustomerPhone = (): string | null => {
  try {
    return localStorage.getItem("guestPhone") || customerAuth.currentUser?.phoneNumber || null;
  } catch {
    return null;
  }
};

/**
 * Save FCM token to Firestore for server-side targeting
 */
/**
 * Store the registration under the TOKEN, not the user id.
 *
 * It used to key on `localStorage.userId`, which is written by nothing on the
 * customer side and so resolved to the literal "guest_user" for every device —
 * meaning all customers shared, and repeatedly overwrote, a single document.
 * A token is already unique per device+browser, which is exactly the grain
 * push targeting needs.
 */
export const saveTokenToFirestore = async (userId: string, token: string) => {
  if (isImpersonating()) return;
  // Phone targeting only trusts a number proven by phone sign-in: the doc gets
  // `verifiedPhone` from the customer's phone-auth session, and
  // firestore.rules reject it unless it equals that session's
  // phone_number claim. A typed/guest phone is no longer written — any
  // device could claim any number with it and receive that customer's
  // pushes. Order-status pushes reach guests via the order's own pushToken
  // (stamped at checkout, see src/lib/orderKeys.ts) instead.
  const verifiedPhone = customerAuth.currentUser?.phoneNumber || null;
  try {
    // Written through the customer app so the request carries the customer's
    // phone-auth token (the default app carries admin/vendor/rider sessions).
    await setDoc(
      doc(customerDb, "fcm_tokens", token),
      {
        token,
        userId,
        verifiedPhone: verifiedPhone ?? deleteField(),
        updatedAt: serverTimestamp(),
        platform: "web",
        userAgent: navigator.userAgent,
      },
      { merge: true }
    );
  } catch (error) {
    console.error("Error saving FCM token to Firestore:", error);
  }
};

// Legacy compatibility export
export const setupPushNotifications = async () => {
  const userId = localStorage.getItem("userId") || "anonymous";
  return initializeNotifications(userId);
};
