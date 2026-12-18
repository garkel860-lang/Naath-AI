import express from "express";
import dotenv from "dotenv";
import { GoogleGenAI } from "@google/genai";
import { NuerBibleStore } from "./biblelookup.js";
import { NuerCorpusStore } from "./nuerCorpusLookup.js";
import { buildNuerContext } from "./nuerNumbers.js";
import { buildLocationContext } from "./locationContext.js";
import { generateWithFallback, friendlyMessage } from "./geminiRetry.js";
import { generateWithProviders, getConfiguredProviders, getProviders } from "./providers.js";
import { generateImage, getImageConfig, createImageLimiter, MAX_PROMPT_CHARS } from "./images.js";
import { registerApiRoutes, requireUser, saveChatTurn, saveImageTurn } from "./db.js";

dotenv.config();

const app = express();
app.set("trust proxy", 1);
const PORT = process.env.PORT || 3000;
const corpusStore = new NuerCorpusStore(process.cwd());

app.use(express.json({ limit: "1mb" }));
app.use(express.static("public"));
registerApiRoutes(app);

const hasGemini = Boolean(process.env.GEMINI_API_KEY);
const fallbackProviders = getConfiguredProviders();
const hasAnyProvider = hasGemini || fallbackProviders.length > 0;

if (!hasAnyProvider) {
    console.warn(
        "WARNING: no AI provider key is set in your .env file " +
        "(GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY or OPENAI_API_KEY)."
    );
} else if (!hasGemini) {
    console.warn("WARNING: GEMINI_API_KEY is not set. Only the fallback providers will be used.");
}
console.log(
    "AI providers:",
    [hasGemini ? "gemini" : null, ...fallbackProviders.map(p => p.name)].filter(Boolean).join(" -> ") || "none"
);

// Gemini is created only when its key exists, so the other providers can still run without it.
const ai = hasGemini ? new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }) : null;

// Load nuer-bible.jsonl (or nuer-bible.json) from the project root
const bibleStore = new NuerBibleStore(process.cwd());

const DEFAULT_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const ALLOWED_MODELS = new Set([
    "gemini-3.5-flash-lite",
    "gemini-4-hydrogen",
    "gemini-3.8-flash"
]);

const BASE_SYSTEM_INSTRUCTION =
    "You are Naath AI, a helpful, articulate, and intelligent AI assistant. " +
    "Provide clear, well-structured answers using clean Markdown formatting and fenced code blocks when sharing code. " +
    "Use the conversation history and saved user memories naturally when relevant. " +
    "When Nuer Bible passages or Nuer language reference material are provided in the context, " +
    "use them accurately and preserve exact Nuer spelling and diacritics. " +
    "You cannot create, draw or show images yourself in this chat. Pictures are made by the app's separate " +
    "image tool: the user presses the Image button, or types /image followed by a description. " +
    "If the user asks you to create, draw or generate an image or picture, do not pretend to do it. " +
    "Briefly tell them to press the Image button or type /image followed by what they want, and offer to help " +
    "write a good description. Never write Markdown images or image links, and never say an image is attached or " +
    "shown below. A history message like \"[Image generated: ...]\" means the app's image tool already made that " +
    "picture; you did not make it.";

function buildSystemInstruction(memories = [], bibleContext = null, corpusContext = null) {
    let instruction = BASE_SYSTEM_INSTRUCTION;

    if (Array.isArray(memories) && memories.length > 0) {
        const cleanMemories = memories
            .filter(item => typeof item === "string" && item.trim())
            .slice(0, 30)
            .map(item => `- ${item.trim().slice(0, 300)}`);

        if (cleanMemories.length > 0) {
            instruction += `\n\nSaved facts about the user:\n${cleanMemories.join("\n")}`;
        }
    }

    if (bibleContext?.contextText) {
        instruction += `\n\nVerified Nuer Bible text retrieved for this request (quote verbatim):\n${bibleContext.contextText}`;
    }

    if (corpusContext?.contextText) {
        instruction += `\n\nVerified Nuer language & grammar reference retrieved for this request:\n${corpusContext.contextText}`;
    }

    return instruction;
}

function resolveModel(requestedModel) {
    if (typeof requestedModel === "string" && ALLOWED_MODELS.has(requestedModel)) {
        return requestedModel;
    }
    return DEFAULT_MODEL;
}

function buildContents(message, history = []) {
    const rawHistory = Array.isArray(history)
        ? history
              .slice(-40)
              .filter(
                  item =>
                      item &&
                      ["user", "ai"].includes(item.role) &&
                      typeof item.text === "string" &&
                      item.text.trim().length > 0
              )
              .map(item => ({
                  role: item.role === "ai" ? "model" : "user",
                  parts: [{ text: item.text.slice(0, 10000) }]
              }))
        : [];

    const normalized = [];
    for (const turn of rawHistory) {
        const prev = normalized[normalized.length - 1];
        if (prev && prev.role === turn.role) {
            prev.parts[0].text += "\n\n" + turn.parts[0].text;
        } else {
            normalized.push(turn);
        }
    }

    if (normalized[0]?.role === "model") {
        normalized.shift();
    }

    const lastTurn = normalized[normalized.length - 1];
    if (lastTurn && lastTurn.role === "user") {
        const msg = message.slice(0, 10000);
        if (!lastTurn.parts[0].text.endsWith(msg)) {
            lastTurn.parts[0].text += "\n\n" + msg;
        }
    } else {
        normalized.push({
            role: "user",
            parts: [{ text: message.slice(0, 10000) }]
        });
    }

    return normalized;
}

// ---------- Provider helpers (Gemini first, then the fallback chain) ----------

const NO_PROVIDER_ERROR =
    "No AI provider key is set in .env (GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY or OPENAI_API_KEY).";

// Uses Gemini's own friendly message when Gemini failed, otherwise a generic one.
function failureMessage(geminiError) {
    return geminiError
        ? friendlyMessage(geminiError)
        : "The AI service is temporarily unavailable. Please try again in a moment.";
}

// Waits for the first piece of text. If Gemini fails before that, nothing has been
// sent to the browser yet, so the server can still switch to the next provider.
async function primeGeminiStream(responseStream) {
    const iterator = responseStream[Symbol.asyncIterator]();
    while (true) {
        const { value, done } = await iterator.next();
        if (done) {
            throw new Error("Gemini returned an empty stream.");
        }
        if (value?.text) {
            return { iterator, firstText: value.text };
        }
    }
}

async function openGeminiStream({ contents, selectedModel, systemInstruction }) {
    const { result: responseStream } = await generateWithFallback(
        model => ai.models.generateContentStream({
            model,
            contents,
            config: {
                systemInstruction
            }
        }),
        selectedModel,
        [...ALLOWED_MODELS]
    );
    return primeGeminiStream(responseStream);
}

function setSseHeaders(res, provider) {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-AI-Provider", provider);
}

// ---------- Image generation (Cloudflare FLUX) ----------

const IMAGE_PROMPT_SYSTEM =
    "Rewrite the user's idea as ONE detailed English prompt for an image generator (maximum 60 words). " +
    "If the idea is written in Nuer or another language, translate its meaning first. " +
    "Describe the subject, setting, style and lighting. Do not ask for text, captions or logos inside the image. " +
    "Reply with the prompt only.";

// Turns the user's idea (possibly in Nuer) into a good English image prompt.
// If no chat model can do it, the original text is used as-is.
async function enhanceImagePrompt(rawPrompt) {
    let system = IMAGE_PROMPT_SYSTEM;
    const corpus = corpusStore.lookupFromMessage(rawPrompt);
    if (corpus?.contextText) {
        system += `\n\nNuer language reference that may help translate the idea:\n${corpus.contextText}`;
    }
    const contents = [{ role: "user", parts: [{ text: rawPrompt }] }];

    let text = "";
    if (ai) {
        try {
            const response = await ai.models.generateContent({
                model: DEFAULT_MODEL,
                contents,
                config: { systemInstruction: system }
            });
            text = (response.text || "").trim();
        } catch (error) {
            console.error("Image prompt enhancement (Gemini) failed:", error?.status ?? error?.message);
        }
    }
    if (!text && fallbackProviders.length > 0) {
        try {
            ({ text } = await generateWithProviders({ systemInstruction: system, contents }));
        } catch (error) {
            console.error("Image prompt enhancement (fallbacks) failed:", error.attempts ?? error.message);
        }
    }

    text = text.replace(/^["'`\s]+|["'`\s]+$/g, "").slice(0, MAX_PROMPT_CHARS);
    return text || rawPrompt;
}

// Protects your free Cloudflare allowance (about 5 images per minute per visitor, 100 per day overall).
const imageLimiter = createImageLimiter({
    perMinute: Number(process.env.IMAGE_PER_MINUTE) || 5,
    perDay: Number(process.env.IMAGE_DAILY_LIMIT) || 100
});

app.post("/image", requireUser, async (req, res) => {
    const raw = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";

    if (raw.length < 3) {
        return res.status(400).json({ error: "Please describe the image you want." });
    }
    if (raw.length > MAX_PROMPT_CHARS) {
        return res.status(400).json({
            error: `Please keep the description under ${MAX_PROMPT_CHARS} characters.`
        });
    }
    if (!getImageConfig().configured) {
        return res.status(501).json({ error: "Image generation is not set up on this server." });
    }

    const allowed = imageLimiter(req.ip);
    if (!allowed.ok) {
        return res.status(429).json({
            error: allowed.reason === "daily"
                ? "The daily image limit has been reached. Please try again tomorrow."
                : "Please wait a minute before making another image."
        });
    }

    // Send { "prompt": "...", "enhance": false } to skip the rewriting step.
    const shouldEnhance = req.body.enhance !== false && (ai || fallbackProviders.length > 0);
    const finalPrompt = shouldEnhance ? await enhanceImagePrompt(raw) : raw;

    try {
        const { dataUrl } = await generateImage(finalPrompt);
        await saveImageTurn(req, dataUrl, finalPrompt);
        res.json({ image: dataUrl, prompt: finalPrompt });
    } catch (error) {
        console.error("Image generation failed:", error.code, error.message);
        if (error.code === "limit") {
            return res.status(429).json({
                error: "Today's free image allowance is used up. Please try again tomorrow."
            });
        }
        if (error.code === "timeout") {
            return res.status(504).json({ error: "Image generation took too long. Please try again." });
        }
        res.status(503).json({
            error: "Image generation is unavailable right now. Please try again in a moment."
        });
    }
});

// Public: only says the server is alive (use this for UptimeRobot)
app.get("/health", (_req, res) => {
    res.json({ ok: true });
});

// Private: the detailed version, only for you
app.get("/status", (req, res) => {
    if (!process.env.STATUS_KEY || req.query.key !== process.env.STATUS_KEY) {
        return res.status(404).end();
    }
    res.json({
        ok: true,
        model: DEFAULT_MODEL,
        hasApiKey: hasGemini,
        imageGeneration: getImageConfig().configured,
        providers: {
            gemini: hasGemini,
            ...Object.fromEntries(getProviders().map(p => [p.name, Boolean(p.apiKey)]))
        },
        bibleLoaded: bibleStore.loaded,
        bibleVerses: bibleStore.verses.length,
        corpusLoaded: corpusStore.loaded,
        corpusChunks: corpusStore.chunks.length
    });
});

app.get("/corpus/lookup", (req, res) => {
    const q = String(req.query.q || "").trim();
    if (!q) {
        return res.status(400).json({ error: "Missing ?q= query parameter." });
    }
    const result = corpusStore.lookupFromMessage(q);
    if (!result) {
        return res.status(404).json({ error: "No matching Nuer corpus entries found." });
    }
    res.json(result);
});

// Streaming AI endpoint (SSE)
app.post("/chat/stream", requireUser, async (req, res) => {
    const { message, history = [], memories = [], model } = req.body;

    if (!hasAnyProvider) {
        return res.status(500).json({ error: NO_PROVIDER_ERROR });
    }

    if (!message || typeof message !== "string" || !message.trim()) {
        return res.status(400).json({ error: "Please provide a message." });
    }

    const bibleContext = bibleStore.lookupFromMessage(message);
    const corpusContext = corpusStore.lookupFromMessage(message);
    const contents = buildContents(message, history);
    const selectedModel = resolveModel(model);
    const systemInstruction = buildSystemInstruction(memories, bibleContext, corpusContext)
    + "\n\n" +
    buildNuerContext({ message, timeZone: req.body.timeZone }) + buildLocationContext(req.body.location);

    // 1) Gemini first
    let primed = null;
    let geminiError = null;
    if (ai) {
        try {
            primed = await openGeminiStream({ contents, selectedModel, systemInstruction });
        } catch (error) {
            geminiError = error;
            console.error("Gemini stream init error:", error);
        }
    }

    if (primed) {
        setSseHeaders(res, "gemini");

        let clientDisconnected = false;
        req.on("close", () => {
            clientDisconnected = true;
        });

        let fullReply = primed.firstText;

        try {
            res.write(`data: ${JSON.stringify({ text: primed.firstText })}\n\n`);

            while (!clientDisconnected) {
                const { value: chunk, done } = await primed.iterator.next();
                if (done) break;
                if (chunk?.text) {
                    fullReply += chunk.text;
                    res.write(`data: ${JSON.stringify({ text: chunk.text })}\n\n`);
                }
            }

            if (!clientDisconnected) {
                res.write("data: [DONE]\n\n");
                res.end();
            }
        } catch (error) {
            // Text has already reached the browser, so it is too late to switch providers.
            console.error("Gemini stream error:", error);
            if (!clientDisconnected) {
                res.write(
                    `data: ${JSON.stringify({ error: friendlyMessage(error) })}\n\n`
                );
                res.end();
            }
        } finally {
            primed.iterator.return?.();
            await saveChatTurn(req, fullReply, selectedModel); 
        }
        return;
    }

    // 2) Fallback providers: they answer in one piece, sent as a single SSE chunk
    try {
        const { text, provider } = await generateWithProviders({ systemInstruction, contents });
        setSseHeaders(res, provider);
        res.write(`data: ${JSON.stringify({ text })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
        await saveChatTurn(req, text, provider);
    } catch (error) {
        console.error("All providers failed:", error.attempts ?? error.message);
        res.status(503).json({ error: failureMessage(geminiError) });
    }
});

// Standard JSON fallback endpoint
app.post("/chat", requireUser, async (req, res) => {
    try {
        if (!hasAnyProvider) {
            return res.status(500).json({ error: NO_PROVIDER_ERROR });
        }

        const { message, history = [], memories = [], model } = req.body;

        if (!message || typeof message !== "string" || !message.trim()) {
            return res.status(400).json({ error: "Please provide a message." });
        }

        const bibleContext = bibleStore.lookupFromMessage(message);
        const corpusContext = corpusStore.lookupFromMessage(message);
        const contents = buildContents(message, history);
        const selectedModel = resolveModel(model);
        const systemInstruction = buildSystemInstruction(memories, bibleContext, corpusContext)
            + "\n\n"
            + buildNuerContext({ message, timeZone: req.body.timeZone })
            + buildLocationContext(req.body.location);

        // 1) Gemini first
        let reply = "";
        let geminiError = null;
        if (ai) {
            try {
                const { result: response } = await generateWithFallback(
                    model => ai.models.generateContent({
                        model,
                        contents,
                        config: {
                            systemInstruction
                        }
                    }),
                    selectedModel,
                    [...ALLOWED_MODELS]
                );
                reply = response.text || "";
            } catch (error) {
                geminiError = error;
                console.error("Gemini error:", error);
            }
        }

        // 2) Fallback providers
        if (!reply) {
            try {
                ({ text: reply } = await generateWithProviders({ systemInstruction, contents }));
            } catch (error) {
                console.error("All providers failed:", error.attempts ?? error.message);
                return res.status(503).json({ error: failureMessage(geminiError) });
            }
        }

        await saveChatTurn(req, reply, selectedModel);
        res.json({ reply });
    } catch (error) {
        console.error("Chat error:", error);
        res.status(503).json({
            error: friendlyMessage(error)
        });
    }
});

app.post("/memory/extract", requireUser, async (req, res) => {
    try {
        const { message, memories = [], model } = req.body;
        if (!message || typeof message !== "string") {
            return res.json({ add: [], remove: [] });
        }

        // Memory extraction stays Gemini-only for now.
        if (!ai) {
            return res.json({ add: [], remove: [] });
        }

        const list = memories.map((m, i) => `${i}: ${m}`).join("\n") || "(none)";

        const prompt =
`You manage long-term memory for a chat assistant.

Existing memories:
${list}

New user message:
"""${message.slice(0, 2000)}"""

Decide if the message contains a lasting fact about the user (name, job, location, language, projects, preferences).
Ignore questions, small talk, and temporary things.
Rules:
- Write each fact as a short sentence starting with "User".
- Do not add a fact that already exists.
- If a new fact replaces or corrects an old one, put the old one's index in "remove".
- Never save passwords, ID numbers, or card numbers.
Return JSON only: {"add": ["..."], "remove": [0]}`;

        const response = await ai.models.generateContent({
            model: resolveModel(model),
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            config: { responseMimeType: "application/json" }
        });

        const data = JSON.parse(response.text);
        res.json({
            add: Array.isArray(data.add)
                ? data.add.filter(x => typeof x === "string" && x.trim()).slice(0, 5)
                : [],
            remove: Array.isArray(data.remove)
                ? data.remove.filter(Number.isInteger)
                : []
        });
    } catch (error) {
        console.error("Memory extract error:", error.message);
        res.json({ add: [], remove: [] });
    }
});

app.listen(PORT, () => {
    console.log(`Naath AI server running on http://localhost:${PORT}`);
});