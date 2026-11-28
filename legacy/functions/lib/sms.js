"use strict";
/**
 * Server-side SMS relay via Meseji, replacing the direct client -> Meseji
 * API call that used to live in src/services/meseji.ts. That call shipped
 * VITE_MESEJI_API_KEY inside the compiled JS bundle (readable by anyone —
 * see dist/assets/*.js), letting anyone send SMS from the SOSIKA sender ID
 * on Sosika's account. The key now lives only in this function's secret.
 *
 * Checkout is anonymous by design (no required sign-in), so this callable
 * can't be gated on `request.auth` the way sendNotification/
 * adminCreditWallet are — doing so would break every order confirmation
 * SMS. Instead, every send must reference a real order, and the recipient
 * must be a party to that order (its customer, one of its vendors, or the
 * fixed ops number): an arbitrary phone/message pair with no matching
 * order is rejected. This isn't full abuse-proofing (a customer who has
 * just placed a real order could still send a handful of messages to that
 * order's own phone numbers), but it closes the "send anything to anyone"
 * relay that a bare API-key move-behind-a-function would otherwise still
 * leave open. Firebase App Check would close the remaining gap and is
 * worth adding later.
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.sendSms = void 0;
const https_1 = require("firebase-functions/v2/https");
const params_1 = require("firebase-functions/params");
const admin = __importStar(require("firebase-admin"));
const phone_1 = require("./phone");
const mesejiApiKey = (0, params_1.defineSecret)("MESEJI_API_KEY");
const MESEJI_API_URL = "https://meseji.co.tz/api/v1/sms/send";
const MESEJI_SENDER_ID = "SOSIKA";
const MAX_MESSAGE_LENGTH = 640; // ~4 SMS segments — generous for an order notification
const ADMIN_OPS_PHONE = (0, phone_1.normalizePhone)("255778903468");
async function isVendorPhoneOnOrder(vendorIds, targetNormalized) {
    if (vendorIds.length === 0)
        return false;
    const db = admin.firestore();
    const snaps = await Promise.all(vendorIds.map((vid) => db.collection("vendors").doc(vid).get()));
    return snaps.some((snap) => {
        const v = snap.data();
        const vendorPhone = v?.phone || v?.listing_data?.phone || v?.auth_info?.phone_number;
        return vendorPhone && (0, phone_1.normalizePhone)(vendorPhone) === targetNormalized;
    });
}
exports.sendSms = (0, https_1.onCall)({ cors: true, secrets: [mesejiApiKey] }, async (request) => {
    const { toPhone, message, orderId } = (request.data || {});
    if (!toPhone || !message || !orderId) {
        throw new https_1.HttpsError("invalid-argument", "toPhone, message and orderId are all required.");
    }
    if (message.length > MAX_MESSAGE_LENGTH) {
        throw new https_1.HttpsError("invalid-argument", `Message exceeds the ${MAX_MESSAGE_LENGTH} character limit.`);
    }
    const targetNormalized = (0, phone_1.normalizePhone)(toPhone);
    if (targetNormalized !== ADMIN_OPS_PHONE) {
        const orderSnap = await admin.firestore().collection("orders").doc(orderId).get();
        if (!orderSnap.exists) {
            throw new https_1.HttpsError("not-found", "No order found matching orderId.");
        }
        const order = orderSnap.data() || {};
        const orderPhoneNormalized = (0, phone_1.normalizePhone)(order.phone || "");
        const vendorIds = order.vendor_ids || [];
        const isOrderCustomer = targetNormalized === orderPhoneNormalized;
        const isOrderVendor = !isOrderCustomer && (await isVendorPhoneOnOrder(vendorIds, targetNormalized));
        if (!isOrderCustomer && !isOrderVendor) {
            throw new https_1.HttpsError("permission-denied", "The recipient phone number is not associated with this order.");
        }
    }
    try {
        const response = await fetch(MESEJI_API_URL, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-api-key": mesejiApiKey.value(),
            },
            body: JSON.stringify({
                sender_id: MESEJI_SENDER_ID,
                message,
                contacts: toPhone,
            }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            console.warn(`[sendSms] Meseji rejected send to [${toPhone}]:`, data);
            return { success: false, message: data?.message || "SMS failed to send." };
        }
        return { success: true };
    }
    catch (err) {
        console.warn(`[sendSms] Meseji send failed for [${toPhone}]:`, err);
        return { success: false, message: err?.message || "SMS failed to send." };
    }
});
//# sourceMappingURL=sms.js.map