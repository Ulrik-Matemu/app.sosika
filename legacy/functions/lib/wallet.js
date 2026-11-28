"use strict";
/**
 * Server-authoritative Sosika Cash wallet operations.
 *
 * Every wallet credit in the app now goes through `creditWalletAtomic` below.
 * The client-side equivalents this replaces (src/context/WalletContext.tsx's
 * `creditWalletBalance` self-reconciliation, and the direct wallet writes in
 * src/components/admin/PhotoModerationConsole.tsx and
 * src/components/admin/WalletConsole.tsx) are removed as part of the same
 * change — Firestore rules now deny client writes to `wallets` and
 * `wallet_transactions` entirely.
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
exports.adminCreditWallet = exports.onFoodPhotoApproved = void 0;
const https_1 = require("firebase-functions/v2/https");
const firestore_1 = require("firebase-functions/v2/firestore");
const admin = __importStar(require("firebase-admin"));
const adminGuard_1 = require("./adminGuard");
const phone_1 = require("./phone");
const DEFAULT_PHOTO_REWARD_TZS = 1000;
async function creditWalletAtomic(params) {
    const db = admin.firestore();
    const walletRef = db.collection("wallets").doc(params.phone);
    const txRef = params.idempotencyKey
        ? db.collection("wallet_transactions").doc(params.idempotencyKey)
        : db.collection("wallet_transactions").doc();
    return db.runTransaction(async (transaction) => {
        const txSnap = await transaction.get(txRef);
        if (txSnap.exists) {
            // Already credited under this idempotency key — read the current
            // balance for the caller rather than re-applying the credit.
            const existingWallet = await transaction.get(walletRef);
            return existingWallet.exists ? (existingWallet.data()?.balance || 0) : 0;
        }
        const walletSnap = await transaction.get(walletRef);
        const currentBalance = walletSnap.exists ? (walletSnap.data()?.balance || 0) : 0;
        const newBalance = currentBalance + params.amount;
        transaction.set(walletRef, { phone: params.phone, balance: newBalance, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
        transaction.set(txRef, {
            id: txRef.id,
            phone: params.phone,
            amount: params.amount,
            type: params.type,
            description: params.description,
            referenceId: params.referenceId || "",
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
        });
        return newBalance;
    });
}
/**
 * onFoodPhotoApproved
 *
 * Fires when an admin flips a food_photo_submissions doc's status to
 * "approved" (src/components/admin/PhotoModerationConsole.tsx, which no
 * longer touches wallets itself). Credits the reward from
 * system_settings/global.photoRewardAmount — never from the submission's
 * own `rewardAmount` field, which is client-supplied at upload time
 * (src/components/my-components/UploadFoodPhotoModal.tsx) and therefore not
 * trustworthy.
 */
exports.onFoodPhotoApproved = (0, firestore_1.onDocumentUpdated)("food_photo_submissions/{submissionId}", async (event) => {
    const before = event.data?.before?.data();
    const after = event.data?.after?.data();
    if (!before || !after)
        return;
    // Only act on the pending/rejected -> approved transition, so re-saving
    // an already-approved doc (or approving twice) never re-credits.
    if (before.status === "approved" || after.status !== "approved")
        return;
    const phone = (0, phone_1.normalizePhone)(after.phone || "");
    if (!phone) {
        console.warn(`[onFoodPhotoApproved] submission ${event.params.submissionId} has no usable phone; skipping credit.`);
        return;
    }
    let rewardAmount = DEFAULT_PHOTO_REWARD_TZS;
    try {
        const settingsSnap = await admin.firestore().collection("system_settings").doc("global").get();
        const configured = settingsSnap.data()?.photoRewardAmount;
        if (typeof configured === "number" && configured > 0) {
            rewardAmount = configured;
        }
    }
    catch (err) {
        console.warn("[onFoodPhotoApproved] Failed to read reward config, using default:", err);
    }
    await creditWalletAtomic({
        phone,
        amount: rewardAmount,
        description: `Reward for approved food photo (${after.menuItemName || "Meal"})`,
        type: "photo_reward",
        referenceId: event.params.submissionId,
        idempotencyKey: `photo_reward_${event.params.submissionId}`,
    });
});
/**
 * adminCreditWallet
 *
 * Replaces the direct wallet write in src/components/admin/WalletConsole.tsx.
 * Used for manual Lipa Namba top-ups and one-off adjustments/refunds.
 */
exports.adminCreditWallet = (0, https_1.onCall)({ cors: true }, async (request) => {
    (0, adminGuard_1.assertIsAdmin)(request);
    const { phone: rawPhone, amount, description, type } = (request.data || {});
    const phone = (0, phone_1.normalizePhone)(rawPhone || "");
    if (!phone) {
        throw new https_1.HttpsError("invalid-argument", "A valid phone number is required.");
    }
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
        throw new https_1.HttpsError("invalid-argument", "Amount must be a positive number.");
    }
    const allowedTypes = ["manual_topup", "refund", "admin_adjustment"];
    const creditType = allowedTypes.includes(type) ? type : "manual_topup";
    const newBalance = await creditWalletAtomic({
        phone,
        amount,
        description: description?.trim() || "Admin wallet adjustment",
        type: creditType,
    });
    return { success: true, phone, balance: newBalance };
});
//# sourceMappingURL=wallet.js.map