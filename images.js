// images.js
// Image generation for Naath AI using Cloudflare Workers AI (FLUX.1 schnell).
// Needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in .env. Keys are never logged.

const DEFAULT_MODEL = "@cf/black-forest-labs/flux-1-schnell";
const DEFAULT_TIMEOUT_MS = 60000;
const ACCOUNT_ID_PATTERN = /^[a-f0-9]{32}$/i;

export const MAX_PROMPT_CHARS = 500;

export class ImageError extends Error {
    // code: "not_configured" | "limit" | "timeout" | "upstream" | "empty"
    constructor(code, message) {
        super(message);
        this.name = "ImageError";
        this.code = code;
    }
}

export function getImageConfig(env = process.env) {
    const accountId = (env.CLOUDFLARE_ACCOUNT_ID || "").trim();
    const token = (env.CLOUDFLARE_API_TOKEN || "").trim();
    return {
        accountId,
        token,
        model: env.CLOUDFLARE_IMAGE_MODEL || DEFAULT_MODEL,
        steps: Math.min(8, Math.max(1, Number(env.IMAGE_STEPS) || 4)),
        configured: ACCOUNT_ID_PATTERN.test(accountId) && Boolean(token)
    };
}

// FLUX returns the picture as base64. Look at the first bytes to label it correctly.
export function detectMime(base64) {
    if (base64.startsWith("/9j/")) return "image/jpeg";
    if (base64.startsWith("iVBOR")) return "image/png";
    if (base64.startsWith("UklGR")) return "image/webp";
    return "image/jpeg";
}

export async function generateImage(
    prompt,
    { env = process.env, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}
) {
    const config = getImageConfig(env);
    if (!config.configured) {
        throw new ImageError("not_configured", "Image generation is not set up on this server.");
    }

    const url =
        `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/ai/run/${config.model}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetchImpl(url, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${config.token}`
            },
            body: JSON.stringify({ prompt, steps: config.steps }),
            signal: controller.signal
        });

        if (response.status === 429) {
            throw new ImageError("limit", "Cloudflare's daily free image allowance is used up.");
        }

        let data = null;
        try {
            data = await response.json();
        } catch {
            // handled below
        }

        if (!response.ok || data?.success === false) {
            // Cloudflare's own message (never contains the token) helps debugging.
            const detail = data?.errors?.[0]?.message ? `: ${String(data.errors[0].message).slice(0, 200)}` : "";
            throw new ImageError("upstream", `Cloudflare returned HTTP ${response.status}${detail}`);
        }

        const base64 = data?.result?.image;
        if (typeof base64 !== "string" || base64.length < 100) {
            throw new ImageError("empty", "Cloudflare returned no image.");
        }

        const mime = detectMime(base64);
        return { dataUrl: `data:${mime};base64,${base64}`, mime };
    } catch (error) {
        if (error instanceof ImageError) throw error;
        if (error?.name === "AbortError") {
            throw new ImageError("timeout", "Image generation timed out.");
        }
        throw new ImageError("upstream", "Could not reach Cloudflare.");
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Simple in-memory limiter that protects the free daily allowance:
 * a per-visitor limit per minute, and one overall daily cap (resets at 00:00 UTC,
 * the same time Cloudflare resets its allowance).
 */
export function createImageLimiter({ perMinute = 5, perDay = 100, now = () => Date.now() } = {}) {
    const recent = new Map(); // ip -> timestamps in the last minute
    let day = new Date(now()).toISOString().slice(0, 10);
    let usedToday = 0;

    return function check(ip) {
        const time = now();
        const today = new Date(time).toISOString().slice(0, 10);
        if (today !== day) {
            day = today;
            usedToday = 0;
        }

        if (usedToday >= perDay) {
            return { ok: false, reason: "daily" };
        }

        const stamps = (recent.get(ip) || []).filter(t => time - t < 60000);
        if (stamps.length >= perMinute) {
            recent.set(ip, stamps);
            return { ok: false, reason: "minute" };
        }

        stamps.push(time);
        recent.set(ip, stamps);
        usedToday += 1;

        // Keep the map from growing forever.
        if (recent.size > 5000) {
            for (const [key, list] of recent) {
                if (!list.some(t => time - t < 60000)) recent.delete(key);
            }
        }
        return { ok: true };
    };
}
