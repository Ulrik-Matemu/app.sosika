import * as admin from "firebase-admin";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10); // YYYY-MM-DD (UTC)
}

// ---------------------------------------------------------------------------
// Quota circuit breaker: shared across every Gemini-calling feature. Once any
// caller sees a 429, every other caller short-circuits for the rest of the
// day instead of burning further requests against a depleted free-tier quota.
// ---------------------------------------------------------------------------

export async function isGeminiQuotaExhaustedToday(db: FirebaseFirestore.Firestore): Promise<boolean> {
  const doc = await db.collection("systemFlags").doc("geminiQuota").get();
  if (!doc.exists) return false;
  const data = doc.data();
  return data?.exhaustedDate === todayKey();
}

export async function markGeminiQuotaExhaustedToday(db: FirebaseFirestore.Firestore): Promise<void> {
  await db.collection("systemFlags").doc("geminiQuota").set({
    exhaustedDate: todayKey(),
    markedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
}

export async function clearGeminiQuotaFlag(db: FirebaseFirestore.Firestore): Promise<void> {
  try {
    await db.collection("systemFlags").doc("geminiQuota").delete();
  } catch (err: any) {
    console.warn("[clearGeminiQuotaFlag] Failed to clear quota flag:", err?.message || err);
  }
}

// ---------------------------------------------------------------------------
// Text generation call with ordered model fallback + retry-on-transient-error.
// A 429 anywhere in the chain stops it immediately (quota is almost always
// account-wide, not per-model) rather than wasting fallback attempts.
// ---------------------------------------------------------------------------

export interface GeminiCallResult {
  text: string | null;
  quotaExhausted: boolean;
  errors: string[];
}

export async function callGeminiWithFallback(
  apiKey: string,
  prompt: string,
  modelsToTry: string[] = ["gemini-2.5-flash", "gemini-2.0-flash", "gemini-1.5-flash"]
): Promise<GeminiCallResult> {
  const errors: string[] = [];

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
          const respJson: any = await resp.json();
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
      } catch (err: any) {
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

// ---------------------------------------------------------------------------
// Embeddings call. Documents and queries must use different task_type values
// for the same model to score well against each other — this is Gemini's
// asymmetric embedding behavior, not a quirk of this codebase.
// ---------------------------------------------------------------------------

export type EmbeddingTaskType = "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY";

export interface EmbedResult {
  values: number[] | null;
  quotaExhausted: boolean;
  error?: string;
}

export async function embedText(
  apiKey: string,
  text: string,
  taskType: EmbeddingTaskType,
  model = "gemini-embedding-001"
): Promise<EmbedResult> {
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

    const respJson: any = await resp.json();
    const values = respJson?.embedding?.values;
    if (!Array.isArray(values) || values.length === 0) {
      return { values: null, quotaExhausted: false, error: "No embedding values in response." };
    }
    return { values, quotaExhausted: false };
  } catch (err: any) {
    return { values: null, quotaExhausted: false, error: err?.message || String(err) };
  }
}

// ---------------------------------------------------------------------------
// Small content hash so write-triggered embedding jobs can skip re-embedding
// when the text that feeds the vector hasn't actually changed (e.g. a vendor
// toggling is_available or price shouldn't burn an embedding call).
// ---------------------------------------------------------------------------

export function hashText(text: string): string {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash << 5) - hash + text.charCodeAt(i);
    hash |= 0;
  }
  return hash.toString(36);
}
