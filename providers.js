// providers.js
// Fallback AI providers for Naath AI: Groq, OpenRouter and OpenAI.
// All three use the OpenAI "chat/completions" format, so one function serves them all.
// Keys come from environment variables only. Keys and request headers are never logged.

const DEFAULT_TIMEOUT_MS = Number(process.env.FALLBACK_TIMEOUT_MS) || 30000;
const DEFAULT_HISTORY_TURNS = Number(process.env.FALLBACK_HISTORY_TURNS) || 10;

// To change the models, set GROQ_MODEL / OPENROUTER_MODEL / OPENAI_MODEL in .env.
// To change the order, set FALLBACK_ORDER=groq,openrouter,openai in .env.
const PROVIDER_DEFS = {
    groq: {
        url: "https://api.groq.com/openai/v1/chat/completions",
        keyEnv: "GROQ_API_KEY",
        modelEnv: "GROQ_MODEL",
        defaultModel: "openai/gpt-oss-120b"
    },
    openrouter: {
        url: "https://openrouter.ai/api/v1/chat/completions",
        keyEnv: "OPENROUTER_API_KEY",
        modelEnv: "OPENROUTER_MODEL",
        defaultModel: "~recursive/flint-latest:free"
    },
    openai: {
        url: "https://api.openai.com/v1/chat/completions",
        keyEnv: "OPENAI_API_KEY",
        modelEnv: "OPENAI_MODEL",
        defaultModel: "gpt-6-luna"
    }
};

const DEFAULT_ORDER = "groq,openrouter,openai";

export class ProviderError extends Error {
    constructor(provider, message, status) {
        super(`${provider}: ${message}`);
        this.name = "ProviderError";
        this.provider = provider;
        this.status = status; // HTTP status number, or "timeout" / "network" / "empty"
    }
}

/** All known providers in the configured order (whether or not a key is set). */
export function getProviders(env = process.env) {
    const names = [
        ...new Set(
            (env.FALLBACK_ORDER || DEFAULT_ORDER)
                .split(",")
                .map(name => name.trim().toLowerCase())
                .filter(name => PROVIDER_DEFS[name])
        )
    ];

    return names.map(name => {
        const def = PROVIDER_DEFS[name];
        return {
            name,
            url: def.url,
            model: env[def.modelEnv] || def.defaultModel,
            apiKey: (env[def.keyEnv] || "").trim()
        };
    });
}

/** Only the providers that have a key set. */
export function getConfiguredProviders(env = process.env) {
    return getProviders(env).filter(provider => provider.apiKey);
}

/**
 * Convert Gemini-style `contents` ([{ role: "user" | "model", parts: [{ text }] }])
 * into OpenAI-style messages, with the system instruction as the first message.
 * Only the last `maxTurns` turns of history are sent (free tiers have small token limits).
 * The system instruction (with the retrieved Nuer context) is always kept whole.
 */
export function toOpenAIMessages(systemInstruction, contents, maxTurns = DEFAULT_HISTORY_TURNS) {
    const turns = (Array.isArray(contents) ? contents : [])
        .map(item => ({
            role: item?.role === "model" ? "assistant" : "user",
            content: (Array.isArray(item?.parts) ? item.parts : [])
                .map(part => (typeof part?.text === "string" ? part.text : ""))
                .join("")
        }))
        .filter(turn => turn.content.trim());

    const recent = turns.slice(-Math.max(1, maxTurns));
    while (recent.length > 1 && recent[0].role !== "user") {
        recent.shift();
    }

    const messages = [];
    if (typeof systemInstruction === "string" && systemInstruction.trim()) {
        messages.push({ role: "system", content: systemInstruction });
    }
    return messages.concat(recent);
}

// Reads only the final answer. The "reasoning" field some models return is ignored on purpose.
function extractText(data) {
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content === "string") {
        return content.trim();
    }
    if (Array.isArray(content)) {
        return content
            .map(part => (typeof part?.text === "string" ? part.text : ""))
            .join("")
            .trim();
    }
    return "";
}

async function callProvider(provider, messages, { timeoutMs, fetchImpl }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetchImpl(provider.url, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${provider.apiKey}`
            },
            body: JSON.stringify({ model: provider.model, messages }),
            signal: controller.signal
        });

        if (!response.ok) {
            throw new ProviderError(provider.name, `HTTP ${response.status}`, response.status);
        }

        const text = extractText(await response.json());
        if (!text) {
            throw new ProviderError(provider.name, "empty reply", "empty");
        }
        return text;
    } catch (error) {
        if (error instanceof ProviderError) throw error;
        if (error?.name === "AbortError") {
            throw new ProviderError(provider.name, "timeout", "timeout");
        }
        throw new ProviderError(provider.name, "network or parse error", "network");
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Try each configured provider in order and return the first non-empty answer.
 * Any failure (429, 413, 5xx, bad key, timeout, network error, empty reply) moves on to the next one.
 * Throws if there are no providers or if all of them fail.
 */
export async function generateWithProviders({
    systemInstruction,
    contents,
    providers = getConfiguredProviders(),
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxTurns = DEFAULT_HISTORY_TURNS,
    fetchImpl = globalThis.fetch,
    logger = console
}) {
    if (!providers.length) {
        const error = new Error("No fallback providers are configured.");
        error.attempts = [];
        throw error;
    }

    const messages = toOpenAIMessages(systemInstruction, contents, maxTurns);
    const attempts = [];

    for (const provider of providers) {
        try {
            const text = await callProvider(provider, messages, { timeoutMs, fetchImpl });
            logger.log(`[fallback] ${provider.name} answered`);
            return { text, provider: provider.name, attempts };
        } catch (error) {
            const status = error?.status ?? "error";
            attempts.push({ provider: provider.name, status });
            logger.warn(`[fallback] ${provider.name} failed (${status})`);
        }
    }

    const error = new Error("All fallback providers failed.");
    error.attempts = attempts;
    throw error;
}