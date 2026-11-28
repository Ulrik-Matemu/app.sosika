"use strict";
/**
 * Recomputes a vendor's or menu item's aggregate rating whenever a review is
 * created. Replaces the direct `transaction.update(vendors|menuItems, ...)`
 * that used to run from the anonymous customer's own browser
 * (src/services/reviews-api.ts:66) — that write is what forced `vendors`
 * and `menuItems` to stay writable by anyone. The review submission itself
 * still happens client-side (Firestore rules validate its shape); only the
 * aggregate rollup on the target document moves server-side.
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
exports.onReviewCreated = void 0;
const firestore_1 = require("firebase-functions/v2/firestore");
const admin = __importStar(require("firebase-admin"));
exports.onReviewCreated = (0, firestore_1.onDocumentCreated)("reviews/{reviewId}", async (event) => {
    const review = event.data?.data();
    if (!review)
        return;
    const targetId = review.targetId;
    const targetType = review.targetType;
    const rating = review.rating;
    if (!targetId || (targetType !== "vendor" && targetType !== "menuItem"))
        return;
    if (typeof rating !== "number")
        return;
    const db = admin.firestore();
    const targetCollection = targetType === "vendor" ? "vendors" : "menuItems";
    const targetRef = db.collection(targetCollection).doc(targetId);
    // Transactional read-modify-write: two reviews landing on the same target
    // in the same instant must not clobber each other's rating contribution.
    await db.runTransaction(async (transaction) => {
        const targetSnap = await transaction.get(targetRef);
        if (!targetSnap.exists) {
            console.warn(`[onReviewCreated] Review ${event.params.reviewId} targets missing ${targetCollection}/${targetId}; skipping rollup.`);
            return;
        }
        const data = targetSnap.data() || {};
        const currentRatingCount = data.ratingCount || 0;
        const currentAverageRating = data.averageRating || 0;
        const newRatingCount = currentRatingCount + 1;
        const newAverageRating = (currentAverageRating * currentRatingCount + rating) / newRatingCount;
        transaction.update(targetRef, {
            ratingCount: newRatingCount,
            averageRating: newAverageRating,
        });
    });
});
//# sourceMappingURL=reviews.js.map