import fs from "fs";
import path from "path";

// Maps English names, Nuer names, common abbreviations, and USFM IDs -> USFM ID
const BOOK_ALIASES = {
    // Old Testament
    gen: "GEN", genesis: "GEN", tuk: "GEN",
    exo: "EXO", exod: "EXO", exodus: "EXO", "ɣöth": "EXO", yoth: "EXO", goth: "EXO",
    lev: "LEV", leviticus: "LEV", liib: "LEV",
    num: "NUM", numbers: "NUM", kuen: "NUM",
    deu: "DEU", deut: "DEU", deuteronomy: "DEU", "ŋuɔ̱t": "DEU", nuot: "DEU", nguot: "DEU",
    jos: "JOS", josh: "JOS", joshua: "JOS", "jɔc": "JOS", joc: "JOS",
    jdg: "JDG", judg: "JDG", judges: "JDG", "ruëëc": "JDG", rueec: "JDG",
    rut: "RUT", ruth: "RUT",
    "1sa": "1SA", "1 samuel": "1SA", "1 sam": "1SA", "1 tham": "1SA",
    "2sa": "2SA", "2 samuel": "2SA", "2 sam": "2SA", "2 tham": "2SA",
    "1ki": "1KI", "1 kings": "1KI", "1 kgs": "1KI", "1 kua̱r": "1KI", "1 kuar": "1KI",
    "2ki": "2KI", "2 kings": "2KI", "2 kgs": "2KI", "2 kua̱r": "2KI", "2 kuar": "2KI",
    "1ch": "1CH", "1 chronicles": "1CH", "1 chron": "1CH", "1 kuɛ̈n": "1CH", "1 kuen": "1CH",
    "2ch": "2CH", "2 chronicles": "2CH", "2 chron": "2CH", "2 kuɛ̈n": "2CH", "2 kuen": "2CH",
    ezr: "EZR", ezra: "EZR", "ɛdh": "EZR", edh: "EZR",
    neh: "NEH", nehemiah: "NEH", "nɛm": "NEH", nem: "NEH",
    est: "EST", esther: "EST", "ɛth": "EST", eth: "EST",
    job: "JOB", "i-yob": "JOB", iyob: "JOB",
    psa: "PSA", ps: "PSA", psalm: "PSA", psalms: "PSA", diit: "PSA",
    pro: "PRO", prov: "PRO", proverbs: "PRO", "pɛl": "PRO", pel: "PRO",
    ecc: "ECC", eccl: "ECC", ecclesiastes: "ECC", "ŋi̱i̱c": "ECC", niic: "ECC", ngiic: "ECC",
    sng: "SNG", song: "SNG", "song of solomon": "SNG", "song of songs": "SNG", "thɔl": "SNG", thol: "SNG",
    isa: "ISA", isaiah: "ISA", "i-ca-yaa": "ISA", icayaa: "ISA",
    jer: "JER", jeremiah: "JER", yir: "JER",
    lam: "LAM", lamentations: "LAM", "jiɛth": "LAM", jieth: "LAM",
    ezk: "EZK", ezek: "EZK", ezekiel: "EZK", "yɛdh": "EZK", yedh: "EZK",
    dan: "DAN", daniel: "DAN",
    hos: "HOS", hosea: "HOS", "ɣocä": "HOS", yoca: "HOS", goca: "HOS",
    jol: "JOL", joel: "JOL", "yo-el": "JOL", yoel: "JOL",
    amo: "AMO", amos: "AMO", "a-mɔth": "AMO", amoth: "AMO",
    oba: "OBA", obadiah: "OBA", obad: "OBA",
    jon: "JON", jonah: "JON", jona: "JON",
    mic: "MIC", micah: "MIC", mikaa: "MIC",
    nam: "NAM", nahum: "NAM", "nɛ̈m": "NAM",
    hab: "HAB", habakkuk: "HAB", "ɣäb": "HAB", yab: "HAB", gab: "HAB",
    zep: "ZEP", zephaniah: "ZEP", "dhɛp": "ZEP", dhep: "ZEP",
    hag: "HAG", haggai: "HAG", "ɣag": "HAG", yag: "HAG", gag: "HAG",
    zec: "ZEC", zechariah: "ZEC", "dhɛk": "ZEC", dhek: "ZEC",
    mal: "MAL", malachi: "MAL", "mɛ̈l": "MAL", mel: "MAL",

    // New Testament
    mat: "MAT", matt: "MAT", matthew: "MAT", "mɛ̈t": "MAT", met: "MAT",
    mrk: "MRK", mark: "MRK", mak: "MRK",
    luk: "LUK", luke: "LUK",
    jhn: "JHN", john: "JHN", "jɔ̱ɔ̱n": "JHN", joon: "JHN",
    act: "ACT", acts: "ACT", "lät": "ACT", lat: "ACT",
    rom: "ROM", romans: "ROM", "röm": "ROM",
    "1co": "1CO", "1 corinthians": "1CO", "1 cor": "1CO", "1 kor": "1CO",
    "2co": "2CO", "2 corinthians": "2CO", "2 cor": "2CO", "2 kor": "2CO",
    gal: "GAL", galatians: "GAL", "gäl": "GAL",
    eph: "EPH", ephesians: "EPH", "ɛpɛ": "EPH", epe: "EPH",
    php: "PHP", phil: "PHP", philippians: "PHP", pil: "PHP",
    col: "COL", colossians: "COL", kol: "COL",
    "1th": "1TH", "1 thessalonians": "1TH", "1 thess": "1TH", "1 thɛ": "1TH", "1 the": "1TH",
    "2th": "2TH", "2 thessalonians": "2TH", "2 thess": "2TH", "2 thɛ": "2TH", "2 the": "2TH",
    "1ti": "1TI", "1 timothy": "1TI", "1 tim": "1TI",
    "2ti": "2TI", "2 timothy": "2TI", "2 tim": "2TI",
    tit: "TIT", titus: "TIT", tay: "TIT",
    phm: "PHM", philemon: "PHM", pay: "PHM",
    heb: "HEB", hebrews: "HEB", "ɣib": "HEB", yib: "HEB", gib: "HEB",
    jas: "JAS", james: "JAS", jem: "JAS",
    "1pe": "1PE", "1 peter": "1PE", "1 pet": "1PE", "1 pit": "1PE",
    "2pe": "2PE", "2 peter": "2PE", "2 pet": "2PE", "2 pit": "2PE",
    "1jn": "1JN", "1 john": "1JN", "1 jɔ̱ɔ̱n": "1JN", "1 joon": "1JN",
    "2jn": "2JN", "2 john": "2JN", "2 jɔ̱ɔ̱n": "2JN", "2 joon": "2JN",
    "3jn": "3JN", "3 john": "3JN", "3 jɔ̱ɔ̱n": "3JN", "3 joon": "3JN",
    jud: "JUD", jude: "JUD", juud: "JUD",
    rev: "REV", revelation: "REV", nyuuth: "REV"
};

function foldNuer(str) {
    return str
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/ɛ/gi, "e")
        .replace(/ɔ/gi, "o")
        .replace(/ŋ/gi, "n")
        .replace(/ɣ/gi, "y")
        .toLowerCase()
        .trim();
}

// Build normalized alias lookup
const NORMALIZED_ALIASES = new Map();
for (const [alias, id] of Object.entries(BOOK_ALIASES)) {
    NORMALIZED_ALIASES.set(alias.toLowerCase(), id);
    NORMALIZED_ALIASES.set(foldNuer(alias), id);
}

// Sort aliases longest-first so "1 John" matches before "John"
const SORTED_ALIAS_KEYS = Array.from(NORMALIZED_ALIASES.keys()).sort((a, b) => b.length - a.length);

export class NuerBibleStore {
    constructor(dataDir = ".") {
        this.verses = [];
        this.byChapter = new Map(); // "BOOK.CH" -> verse[]
        this.bookMeta = new Map();  // "BOOK" -> { id, name, en, chaptersCount }
        this.loaded = false;
        this.load(dataDir);
    }

    load(dataDir) {
        const jsonlPath = path.join(dataDir, "nuer-bible.jsonl");
        const jsonPath = path.join(dataDir, "nuer-bible.json");

        if (fs.existsSync(jsonlPath)) {
            const raw = fs.readFileSync(jsonlPath, "utf-8");
            for (const line of raw.split("\n")) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                const rec = JSON.parse(trimmed);
                this._indexRecord(rec);
            }
            this.loaded = true;
            console.log(`[Bible] Loaded ${this.verses.length} verses from nuer-bible.jsonl`);
            return;
        }

        if (fs.existsSync(jsonPath)) {
            const data = JSON.parse(fs.readFileSync(jsonPath, "utf-8"));
            for (const book of data.books || []) {
                for (const ch of book.chapters || []) {
                    let heading = null;
                    for (const blk of ch.blocks || []) {
                        if (blk.type === "heading") {
                            heading = blk.text;
                        } else if (blk.type === "verse") {
                            const vStr = blk.verseEnd ? `${blk.verse}-${blk.verseEnd}` : String(blk.verse);
                            this._indexRecord({
                                id: `${book.id}.${ch.chapter}.${blk.verse}`,
                                book_id: book.id,
                                book_name: book.name,
                                book_en: book.id,
                                chapter: ch.chapter,
                                verse: blk.verse,
                                verseEnd: blk.verseEnd,
                                reference: `${book.name} ${ch.chapter}:${vStr}`,
                                heading,
                                text: blk.text,
                                bracketed: blk.bracketed || false
                            });
                        }
                    }
                }
            }
            this.loaded = true;
            console.log(`[Bible] Loaded ${this.verses.length} verses from nuer-bible.json`);
            return;
        }

        console.warn("[Bible] Neither nuer-bible.jsonl nor nuer-bible.json found in", dataDir);
    }

    _indexRecord(rec) {
        rec._foldedText = foldNuer(rec.text);
        rec._foldedHeading = rec.heading ? foldNuer(rec.heading) : "";
        this.verses.push(rec);

        const key = `${rec.book_id}.${rec.chapter}`;
        if (!this.byChapter.has(key)) this.byChapter.set(key, []);
        this.byChapter.get(key).push(rec);

        const meta = this.bookMeta.get(rec.book_id) || {
            id: rec.book_id,
            name: rec.book_name,
            en: rec.book_en,
            maxChapter: 0
        };
        if (rec.chapter > meta.maxChapter) meta.maxChapter = rec.chapter;
        this.bookMeta.set(rec.book_id, meta);
    }

    resolveBookId(rawName) {
        if (!rawName) return null;
        const clean = rawName.trim().toLowerCase();
        return NORMALIZED_ALIASES.get(clean) || NORMALIZED_ALIASES.get(foldNuer(clean)) || null;
    }

    getChapter(bookId, chapter) {
        return this.byChapter.get(`${bookId}.${chapter}`) || [];
    }

    getVerses(bookId, chapter, verseStart, verseEnd = null) {
        const chVerses = this.getChapter(bookId, chapter);
        const end = verseEnd ?? verseStart;
        return chVerses.filter(v => {
            const vEnd = v.verseEnd ?? v.verse;
            return vEnd >= verseStart && v.verse <= end;
        });
    }

    searchKeywords(query, limit = 8) {
        const foldedQ = foldNuer(query);
        const tokens = foldedQ
            .split(/[^a-z0-9]+/)
            .filter(t => t.length >= 3 && !["bible", "verse", "chapter", "nuer", "find", "read", "show", "about", "what", "does", "say"].includes(t));

        if (tokens.length === 0) return [];

        const scored = [];
        for (const v of this.verses) {
            let score = 0;
            for (const tok of tokens) {
                if (v._foldedText.includes(tok)) score += 2;
                if (v._foldedHeading.includes(tok)) score += 1;
            }
            if (score > 0) scored.push({ score, v });
        }

        scored.sort((a, b) => b.score - a.score);
        return scored.slice(0, limit).map(item => item.v);
    }

    /**
     * Parses a user message for Bible references (e.g. "John 3:16", "Luk 2:1-7", "Psalm 23", "Mak 1")
     * or keyword queries, and returns a structured lookup result + prompt context string.
     */
    lookupFromMessage(message) {
        if (!this.loaded || !message) return null;

        const foldedMsg = foldNuer(message);
        const refs = [];

        // Match "<book> <chapter>(:<verse>(-<verseEnd>)?)?"
        const pattern = new RegExp(
            `\\b(${SORTED_ALIAS_KEYS.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\s+(\\d{1,3})(?:\\s*[:.]\\s*(\\d{1,3})(?:\\s*[-–—]\\s*(\\d{1,3}))?)?\\b`,
            "gi"
        );

        let match;
        while ((match = pattern.exec(foldedMsg)) !== null) {
            const bookId = this.resolveBookId(match[1]);
            const chapter = Number(match[2]);
            const verseStart = match[3] ? Number(match[3]) : null;
            const verseEnd = match[4] ? Number(match[4]) : null;
            if (!bookId || !chapter) continue;

            if (verseStart !== null) {
                const found = this.getVerses(bookId, chapter, verseStart, verseEnd);
                if (found.length > 0) {
                    refs.push({ type: "verses", bookId, chapter, verseStart, verseEnd, items: found });
                }
            } else {
                const found = this.getChapter(bookId, chapter);
                if (found.length > 0) {
                    refs.push({ type: "chapter", bookId, chapter, items: found });
                }
            }
        }

        if (refs.length > 0) {
            const formatted = refs.map(r => {
                const meta = this.bookMeta.get(r.bookId);
                const header = r.type === "chapter"
                    ? `${meta?.name || r.bookId} (${meta?.en || r.bookId}) Chapter ${r.chapter} (${r.items.length} verses)`
                    : `${meta?.name || r.bookId} (${meta?.en || r.bookId}) ${r.chapter}:${r.verseStart}${r.verseEnd ? `-${r.verseEnd}` : ""}`;
                const lines = [];
                let lastHeading = null;
                for (const v of r.items) {
                    if (v.heading && v.heading !== lastHeading) {
                        if (lines.length > 0) lines.push("");
                        lines.push(`#### ${v.heading}`);
                        lastHeading = v.heading;
                    }
                    const num = v.verseEnd ? `${v.verse}-${v.verseEnd}` : v.verse;
                    lines.push(`${num} ${v.text}`);
                }
                return `### ${header}\n${lines.join("\n")}`;
            }).join("\n\n");

            return { mode: "reference", refs, contextText: formatted };
        }

        // Fallback: if user explicitly mentions bible/scripture/verse/nuer word search
        if (/\b(bible|scripture|verse|chapter|ruac kuoth|nuer)\b/i.test(foldedMsg)) {
            const hits = this.searchKeywords(message, 8);
            if (hits.length > 0) {
                const lines = hits.map(v => `- **${v.reference}** (${v.reference_en}): ${v.text}`);
                return {
                    mode: "search",
                    hits,
                    contextText: `### Matching Nuer Bible Verses\n${lines.join("\n")}`
                };
            }
        }

        return null;
    }
}