"use strict";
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
exports.isGeminiQuotaExhaustedToday = isGeminiQuotaExhaustedToday;
exports.markGeminiQuotaExhaustedToday = markGeminiQuotaExhaustedToday;
exports.clearGeminiQuotaFlag = clearGeminiQuotaFlag;
exports.callGeminiWithFallback = callGeminiWithFallback;
exports.embedText = embedText;
exports.hashText = hashText;
const admin = __importStar(require("firebase-admin"));
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
function todayKey() {
    return new Date().toISOString().slice(0, 10); // YYYY-MM-DD (UTC)
}
// ---------------------------------------------------------------------------
// Quota circuit breaker: shared across every Gemini-calling feature. Once any
// caller sees a 429, every other caller short-circuits for the rest of the
// day instead of burning further requests against a depleted free-tier quota.
// ---------------------------------------------------------------------------
async function isGeminiQuotaExhaustedToday(db) {
    const doc = await db.collection("systemFlags").doc("geminiQuota").get();
    if (!doc.exists)
        return false;
    const data = doc.data();
    return data?.exhaustedDate === todayKey();
}
async function markGeminiQuotaExhaustedToday(db) {
    await db.collection("systemFlags").doc("geminiQuota").set({
        exhaustedDate: todayKey(),
        markedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
}
async function clearGeminiQuotaFlag(db) {
    try {
        await db.collection("systemFlags").doc("geminiQuota").delete();
    }
    catch (err) {
        console.warn("[clearGeminiQuotaFlag] Failed to clear quota flag:", err?.message || err);
    }
}
async function callGeminiWithFallback(apiKey, prompt, modelsToTry = ["gemini-2.5-flash", "gemini-2.0-flash", "gemini-1.5-flash"]) {
    const errors = [];
    for (const modelName of modelsToTry) {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`;
        const maxAttemptsForThisModel = 2; // 1 initial + 1 retry on transient failure
        for (let attempt = 1; attempt <= maxAttemptsForThisModel; attempt++) {
            try {
                const controller = new AbortController();
                const timeout = setTimeout(() => controller.abort(), 30000);
                const resp = await fetch(url, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        contents: [{ parts: [{ text: prompt }] }],
                        generationConfig: {
                            responseMimeType: "application/json",
                            temperature: 0.7,
                        },
                    }),
                    signal: controller.signal,
                });
                clearTimeout(timeout);
                if (resp.status === 429) {
                    const errText = await resp.text();
                    errors.push(`Model ${modelName} rate-limited (429): ${errText}`);
                    return { text: null, quotaExhausted: true, errors };
                }
                if (resp.ok) {
                    const respJson = await resp.json();
                    const candidateText = respJson?.candidates?.[0]?.content?.parts?.[0]?.text;
                    if (candidateText) {
                        return { text: candidateText, quotaExhausted: false, errors };
                    }
                    errors.push(`Model ${modelName} returned 200 but no candidate text (possibly safety-filtered).`);
                    break; // don't retry same model on empty content, move to next model
                }
                const errText = await resp.text();
                errors.push(`Model ${modelName} attempt ${attempt} returned status ${resp.status}: ${errText}`);
                if (attempt < maxAttemptsForThisModel && resp.status >= 500) {
                    await sleep(1500 * attempt);
                    continue;
                }
                break; // permanent-looking error (4xx other than 429), move to next model
            }
            catch (err) {
                errors.push(`Model ${modelName} attempt ${attempt} threw: ${err?.message || err}`);
                if (attempt < maxAttemptsForThisModel) {
                    await sleep(1500 * attempt);
                    continue;
                }
            }
        }
    }
    return { text: null, quotaExhausted: false, errors };
}
async function embedText(apiKey, text, taskType, model = "gemini-embedding-001") {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:embedContent?key=${apiKey}`;
    try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);
        const resp = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                model: `models/${model}`,
                content: { parts: [{ text }] },
                taskType,
                outputDimensionality: 768,
            }),
            signal: controller.signal,
        });
        clearTimeout(timeout);
        if (resp.status === 429) {
            const errText = await resp.text();
            return { values: null, quotaExhausted: true, error: `429: ${errText}` };
        }
        if (!resp.ok) {
            const errText = await resp.text();
            return { values: null, quotaExhausted: false, error: `${resp.status}: ${errText}` };
        }
        const respJson = await resp.json();
        const values = respJson?.embedding?.values;
        if (!Array.isArray(values) || values.length === 0) {
            return { values: null, quotaExhausted: false, error: "No embedding values in response." };
        }
        return { values, quotaExhausted: false };
    }
    catch (err) {
        return { values: null, quotaExhausted: false, error: err?.message || String(err) };
    }
}
// ---------------------------------------------------------------------------
// Small content hash so write-triggered embedding jobs can skip re-embedding
// when the text that feeds the vector hasn't actually changed (e.g. a vendor
// toggling is_available or price shouldn't burn an embedding call).
// ---------------------------------------------------------------------------
function hashText(text) {
    let hash = 0;
    for (let i = 0; i < text.length; i++) {
        hash = (hash << 5) - hash + text.charCodeAt(i);
        hash |= 0;
    }
    return hash.toString(36);
}
//# sourceMappingURL=gemini.js.map