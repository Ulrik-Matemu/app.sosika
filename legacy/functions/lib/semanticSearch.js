"use strict";
/**
 * Semantic re-ranking for mood/search results. Callable is unauthenticated
 * by design — browsing/search happens before checkout, same as the rest of
 * Sosika's anonymous-by-default flow (see sms.ts) — so input is validated
 * defensively instead of gated on request.auth.
 *
 * This never *narrows* results: it only returns an ordering signal over a
 * caller-supplied candidate set. src/pages/mood/api/mood-api.tsx merges this
 * with its existing category/keyword matches, and simply skips the merge
 * (falling back to today's behavior unchanged) whenever this returns
 * degraded: true.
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
exports.semanticSearchMenuItems = void 0;
const https_1 = require("firebase-functions/v2/https");
const params_1 = require("firebase-functions/params");
const admin = __importStar(require("firebase-admin"));
const gemini_1 = require("./lib/gemini");
const menuEmbeddings_1 = require("./menuEmbeddings");
const geminiApiKey = (0, params_1.defineSecret)("GEMINI_API_KEY");
const QUERY_EMBEDDING_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h — "pizza" means the same thing all day
const MAX_CANDIDATE_IDS = 500;
const MAX_QUERY_LENGTH = 100;
async function getCachedQueryEmbedding(db, normalizedQuery) {
    const cacheRef = db.collection("searchEmbeddingCache").doc((0, gemini_1.hashText)(normalizedQuery));
    const snap = await cacheRef.get();
    if (!snap.exists)
        return null;
    const data = snap.data();
    const updatedAtMs = data?.updatedAt?.toMillis?.() ?? 0;
    if (Date.now() - updatedAtMs > QUERY_EMBEDDING_CACHE_TTL_MS)
        return null;
    const vectorValue = data?.embedding;
    // Firestore Admin SDK Vector exposes its raw numbers via toArray().
    const values = typeof vectorValue?.toArray === "function" ? vectorValue.toArray() : null;
    return Array.isArray(values) && values.length > 0 ? values : null;
}
async function setCachedQueryEmbedding(db, normalizedQuery, values) {
    const cacheRef = db.collection("searchEmbeddingCache").doc((0, gemini_1.hashText)(normalizedQuery));
    await cacheRef.set({
        query: normalizedQuery,
        embedding: admin.firestore.FieldValue.vector(values),
        model: menuEmbeddings_1.EMBEDDING_MODEL,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
}
exports.semanticSearchMenuItems = (0, https_1.onCall)({ cors: true, secrets: [geminiApiKey] }, async (request) => {
    const { query, candidateItemIds } = (request.data || {});
    if (!query || typeof query !== "string" || !query.trim()) {
        throw new https_1.HttpsError("invalid-argument", "'query' must be a non-empty string.");
    }
    if (query.length > MAX_QUERY_LENGTH) {
        throw new https_1.HttpsError("invalid-argument", `'query' must be under ${MAX_QUERY_LENGTH} characters.`);
    }
    if (!Array.isArray(candidateItemIds) || candidateItemIds.length === 0) {
        return { degraded: true, reason: "No candidate items supplied.", ranked: [] };
    }
    if (candidateItemIds.length > MAX_CANDIDATE_IDS) {
        throw new https_1.HttpsError("invalid-argument", `'candidateItemIds' must not exceed ${MAX_CANDIDATE_IDS} entries.`);
    }
    const db = admin.firestore();
    if (await (0, gemini_1.isGeminiQuotaExhaustedToday)(db)) {
        return { degraded: true, reason: "Gemini quota exhausted today.", ranked: [] };
    }
    const apiKey = geminiApiKey.value() || process.env.GEMINI_API_KEY;
    if (!apiKey) {
        return { degraded: true, reason: "GEMINI_API_KEY not configured.", ranked: [] };
    }
    const normalizedQuery = query.trim().toLowerCase();
    let queryVector = await getCachedQueryEmbedding(db, normalizedQuery);
    if (!queryVector) {
        const embedResult = await (0, gemini_1.embedText)(apiKey, normalizedQuery, "RETRIEVAL_QUERY", menuEmbeddings_1.EMBEDDING_MODEL);
        if (!embedResult.values) {
            return {
                degraded: true,
                reason: embedResult.error || "Failed to embed query.",
                ranked: [],
            };
        }
        queryVector = embedResult.values;
        await setCachedQueryEmbedding(db, normalizedQuery, queryVector);
    }
    const candidateSet = new Set(candidateItemIds);
    try {
        // Firestore's findNearest doesn't combine well with an `in` pre-filter
        // over hundreds of candidate IDs, so we search a broader neighborhood
        // and intersect with the caller's candidates in memory. Sosika's
        // regional catalog is small enough that this stays well within
        // Firestore's brute-force KNN performance envelope.
        const snapshot = await db
            .collection("menuItems")
            .findNearest({
            vectorField: "embedding",
            queryVector: admin.firestore.FieldValue.vector(queryVector),
            limit: Math.min(candidateItemIds.length * 3, 300),
            distanceMeasure: "COSINE",
            distanceResultField: "_vectorDistance",
        })
            .get();
        const ranked = [];
        snapshot.forEach((doc) => {
            if (!candidateSet.has(doc.id))
                return;
            const distance = doc.get("_vectorDistance") ?? 0;
            ranked.push({ id: doc.id, score: 1 - distance }); // cosine distance -> similarity
        });
        return { degraded: false, ranked };
    }
    catch (err) {
        console.error("[semanticSearchMenuItems] findNearest failed:", err?.message || err);
        return { degraded: true, reason: err?.message || "Vector search failed.", ranked: [] };
    }
});
//# sourceMappingURL=semanticSearch.js.map