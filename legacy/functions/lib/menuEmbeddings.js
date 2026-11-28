"use strict";
/**
 * Keeps a semantic-search embedding on every menuItems doc up to date.
 * Fires on every write, but only calls Gemini when the text that feeds the
 * vector (name/description/category/tags) actually changed — a vendor
 * toggling is_available or editing price should never burn an embedding call.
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
exports.onMenuItemWrittenEmbed = exports.EMBEDDING_DIMENSIONS = exports.EMBEDDING_MODEL = void 0;
const firestore_1 = require("firebase-functions/v2/firestore");
const params_1 = require("firebase-functions/params");
const admin = __importStar(require("firebase-admin"));
const gemini_1 = require("./lib/gemini");
const geminiApiKey = (0, params_1.defineSecret)("GEMINI_API_KEY");
exports.EMBEDDING_MODEL = "gemini-embedding-001";
exports.EMBEDDING_DIMENSIONS = 768;
function buildEmbeddingSourceText(data) {
    const name = data.name || "";
    const description = data.description || "";
    const category = data.category || "";
    const tags = Array.isArray(data.tags) ? data.tags.join(", ") : "";
    return `${name}. ${description}. Category: ${category}. ${tags}`.trim();
}
exports.onMenuItemWrittenEmbed = (0, firestore_1.onDocumentWritten)({ document: "menuItems/{itemId}", secrets: [geminiApiKey] }, async (event) => {
    const after = event.data?.after;
    if (!after || !after.exists)
        return; // deleted, nothing to embed
    const data = after.data();
    if (!data)
        return;
    const sourceText = buildEmbeddingSourceText(data);
    if (!sourceText || sourceText.replace(/[.\s]/g, "") === "")
        return;
    const newHash = (0, gemini_1.hashText)(sourceText);
    if (data.embeddingHash === newHash) {
        // Name/description/category/tags haven't changed since the last
        // embed — skip the API call entirely.
        return;
    }
    const db = admin.firestore();
    if (await (0, gemini_1.isGeminiQuotaExhaustedToday)(db)) {
        console.warn(`[onMenuItemWrittenEmbed] Skipping ${event.params.itemId}: Gemini quota exhausted today.`);
        return;
    }
    const apiKey = geminiApiKey.value() || process.env.GEMINI_API_KEY;
    if (!apiKey) {
        console.error("[onMenuItemWrittenEmbed] GEMINI_API_KEY not configured.");
        return;
    }
    const result = await (0, gemini_1.embedText)(apiKey, sourceText, "RETRIEVAL_DOCUMENT", exports.EMBEDDING_MODEL);
    if (!result.values) {
        console.warn(`[onMenuItemWrittenEmbed] Failed to embed menuItems/${event.params.itemId}: ${result.error || "unknown error"}`);
        return;
    }
    await after.ref.update({
        embedding: admin.firestore.FieldValue.vector(result.values),
        embeddingHash: newHash,
        embeddingModel: exports.EMBEDDING_MODEL,
        embeddingUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
});
//# sourceMappingURL=menuEmbeddings.js.map