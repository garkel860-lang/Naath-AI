// geminiRetry.js
// Handles Gemini "high demand" (503) and similar temporary errors:
//   1. retry once after a short pause,
//   2. then try the next model in the list,
//   3. if everything fails, return a short, friendly message instead of raw JSON.

const RETRYABLE_STATUS = new Set([429, 500, 503, 504]);

// Gemini errors carry the status as a number, or only inside the message text.
function statusOf(error) {
    if (typeof error?.status === "number") return error.status;
    const match = String(error?.message || "").match(/"code"\s*:\s*(\d{3})/);
    return match ? Number(match[1]) : null;
}

export function isRetryable(error) {
    const status = statusOf(error);
    if (status !== null) return RETRYABLE_STATUS.has(status);
    return /UNAVAILABLE|overloaded|high demand|fetch failed|ECONNRESET|ETIMEDOUT/i.test(
        String(error?.message || "")
    );
}

// Text that is safe to show to users (no raw JSON, no technical details).
export function friendlyMessage(error) {
    const status = statusOf(error);
    if (status === 429) return "Naath AI is receiving too many requests right now. Please wait a minute and try again.";
    if (status === 503 || isRetryable(error)) return "Naath AI is very busy right now. Please try again in a few moments.";
    if (status === 400 || status === 401 || status === 403) return "Naath AI is not set up correctly on the server. Please tell the site owner.";
    return "Something went wrong while contacting the AI. Please try again.";
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Runs call(model) and returns { result, model }.
 * Tries `primary` first, then each model in `fallbacks`.
 * Each model gets `attemptsPerModel` tries, with a short pause (and a little
 * random jitter) between tries. Errors that retrying cannot fix are thrown at once.
 */
export async function generateWithFallback(call, primary, fallbacks = [], options = {}) {
    const { attemptsPerModel = 2, baseDelayMs = 700 } = options;
    const models = [primary, ...fallbacks.filter(m => m !== primary)];
    let lastError;

    for (const model of models) {
        for (let attempt = 1; attempt <= attemptsPerModel; attempt++) {
            try {
                const result = await call(model);
                if (model !== primary) console.warn(`Gemini: answered with fallback model ${model}`);
                return { result, model };
            } catch (error) {
                lastError = error;
                console.warn(`Gemini ${model} attempt ${attempt} failed (${statusOf(error) ?? "no status"})`);
                if (!isRetryable(error)) throw error;
                if (attempt < attemptsPerModel) {
                    await sleep(baseDelayMs * 2 ** (attempt - 1) + Math.random() * 250);
                }
            }
        }
    }
    throw lastError;
}