import fs from "fs";
import path from "path";

const STOP_WORDS = new Set([
    "a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "does",
    "for", "from", "how", "i", "in", "is", "it", "me", "my", "of", "on",
    "or", "please", "say", "tell", "that", "the", "this", "to", "what",
    "when", "where", "which", "who", "why", "with", "you", "your", "nuer"
]);

function foldNuer(str) {
    return str
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/ɣ/g, "h")
        .replace(/ŋ/g, "ng")
        .replace(/ɛ/g, "e")
        .replace(/ɔ/g, "o");
}

function tokenize(text, fold = false) {
    const cleaned = (fold ? foldNuer(text) : text.toLowerCase().normalize("NFC"))
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();
    if (!cleaned) return [];
    return cleaned.split(/\s+/).filter(t => t.length > 1 && !STOP_WORDS.has(t));
}

function detectPreferredTypes(query) {
    const q = query.toLowerCase();
    const prefs = new Set();
    if (/\b(alphabet|pronounc|phonetic|sound|vowel|consonant|tone|spell)\b/.test(q)) {
        prefs.add("phonetic_guide");
    }
    if (/\b(grammar|rule|tense|aspect|plural|singular|case|pronoun|verb|morphology|paradigm)\b/.test(q)) {
        prefs.add("grammar_rule");
        prefs.add("sentence_paradigm");
    }
    if (/\b(vocab|word|mean|meaning|translate|translation|dictionary|how do you say)\b/.test(q)) {
        prefs.add("vocabulary");
        prefs.add("sentence_examples");
        prefs.add("dialogue");
    }
    if (/\b(dialogue|conversation|story|greet|greeting|phrase)\b/.test(q)) {
        prefs.add("dialogue");
        prefs.add("sentence_examples");
    }
    if (/\b(culture|cultural|kinship|custom|note)\b/.test(q)) {
        prefs.add("cultural_grammar_note");
    }
    return prefs;
}

export class NuerCorpusStore {
    constructor(projectRoot) {
        this.loaded = false;
        this.chunks = [];
        this.dfExact = new Map();
        this.dfFolded = new Map();
        this.avgDocLen = 1;

        const filePath = path.join(projectRoot, "nuer_rag_corpus.jsonl");
        if (!fs.existsSync(filePath)) {
            console.warn("WARNING: nuer_rag_corpus.jsonl not found in project root.");
            return;
        }

        try {
            const raw = fs.readFileSync(filePath, "utf8");
            const lines = raw.split(/\r?\n/).filter(line => line.trim());
            let totalLen = 0;

            for (const line of lines) {
                const doc = JSON.parse(line);
                const exactTokens = tokenize(`${doc.title || ""} ${doc.text || ""}`, false);
                const foldedTokens = tokenize(`${doc.title || ""} ${doc.text || ""}`, true);
                const titleTokens = new Set(tokenize(`${doc.title || ""} ${doc.category || ""}`, true));

                const tfExact = new Map();
                for (const t of exactTokens) tfExact.set(t, (tfExact.get(t) || 0) + 1);
                for (const t of tfExact.keys()) this.dfExact.set(t, (this.dfExact.get(t) || 0) + 1);

                const tfFolded = new Map();
                for (const t of foldedTokens) tfFolded.set(t, (tfFolded.get(t) || 0) + 1);
                for (const t of tfFolded.keys()) this.dfFolded.set(t, (this.dfFolded.get(t) || 0) + 1);

                totalLen += foldedTokens.length;
                this.chunks.push({
                    ...doc,
                    tfExact,
                    tfFolded,
                    titleTokens,
                    len: foldedTokens.length || 1
                });
            }

            this.avgDocLen = totalLen / Math.max(this.chunks.length, 1);
            this.loaded = this.chunks.length > 0;
            console.log(`Loaded ${this.chunks.length} Nuer RAG corpus chunks.`);
        } catch (err) {
            console.error("Failed to load nuer_rag_corpus.jsonl:", err.message);
        }
    }

    lookupFromMessage(message, { topK = 5, maxChars = 4500 } = {}) {
        if (!this.loaded || typeof message !== "string" || !message.trim()) {
            return null;
        }

        const qExact = tokenize(message, false);
        const qFolded = tokenize(message, true);
        if (qFolded.length === 0) return null;

        const preferredTypes = detectPreferredTypes(message);
        const N = this.chunks.length;
        const k1 = 1.5;
        const b = 0.75;

        const scored = [];
        for (const doc of this.chunks) {
            let score = 0;
            const normFactor = 1 - b + b * (doc.len / this.avgDocLen);

            // Exact diacritic-preserving BM25 (weighted higher)
            for (const term of qExact) {
                const tf = doc.tfExact.get(term) || 0;
                if (!tf) continue;
                const df = this.dfExact.get(term) || 1;
                const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
                score += 1.4 * idf * ((tf * (k1 + 1)) / (tf + k1 * normFactor));
            }

            // Diacritic-folded BM25 fallback
            for (const term of qFolded) {
                const tf = doc.tfFolded.get(term) || 0;
                if (!tf) continue;
                const df = this.dfFolded.get(term) || 1;
                const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
                score += idf * ((tf * (k1 + 1)) / (tf + k1 * normFactor));

                if (doc.titleTokens.has(term)) {
                    score += 1.5;
                }
            }

            if (score > 0 && preferredTypes.has(doc.content_type)) {
                score *= 1.25;
            }

            if (score >= 2.0) {
                scored.push({ doc, score });
            }
        }

        if (scored.length === 0) return null;

        scored.sort((a, b) => b.score - a.score);

        const selected = [];
        let usedChars = 0;
        for (const { doc, score } of scored.slice(0, topK * 2)) {
            if (selected.length >= topK) break;
            if (usedChars + doc.text.length > maxChars && selected.length > 0) continue;
            selected.push({
                id: doc.id,
                section: doc.section,
                category: doc.category,
                title: doc.title,
                content_type: doc.content_type,
                score: Number(score.toFixed(2)),
                text: doc.text
            });
            usedChars += doc.text.length;
        }

        if (selected.length === 0) return null;

        const contextText = selected
            .map(c => `[${c.id} | ${c.content_type}]\n${c.text}`)
            .join("\n\n---\n\n");

        return { chunks: selected, contextText };
    }
}