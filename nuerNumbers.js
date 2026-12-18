// nuerNumbers.js
// Nuer (Thok Naath) numbers and date/time, ported from the Nuer number page.
// Words and rules are copied from that page. Used by server.js to give the AI
// the exact Nuer forms, so it does not have to invent number words.

const words = ["baŋ", "kɛl", "rɛw", "diɔ̱k", "ŋuaan",
               "dhieec", "bäkɛl", "bärɔw", "bädäk", "bäŋuan", "wäl"];
const DAYS = ["Cäŋ Kuɔth", "Jiëc la̱t", "Rɛw lätni̱", "Diɔ̱k lätni̱",
              "Ŋuaan lätni̱", "Dhieec lätni̱", "Bäkɛl lätni̱"];
const DAY_PARTS = [
  [0, 1, "wädär"], [1, 4, "wäär"], [4, 6, "bak ɣɔaa"], [6, 11, "run waŋ"],
  [11, 13, "cäŋ däär"], [13, 15, "ga̱ŋ ca̱ŋ"], [15, 18, "thiaŋ"],
  [18, 20, "nyaŋ thiaŋ"], [20, 24, "wäär"]
];
const TENS = "jiɛn", AND = "wi̱dɛ", DIV_WORD = "mi̱";
const EMPTY = "Bi̱ gɔ̱a̱a̱r jɔɔc wanɛmɛ";
const ERR = "Läthni̱ kuɛ̈n ɛ tokɛ kä 0-999999999999999999";
const DIVZERO = "Cɛ luäŋ kɛ dääk kä baŋ";
const THOUSAND_WORDS = [
  { one: "ki̱th", many: "ki̱thni̱" },
  { one: "bathdɔɔr", many: "bathdɔɔri̱" }
];
const SCALES = [
  [10n ** 15n, "kua-di̱li̱öön", "kua-di̱li̱ööni̱"],
  [10n ** 12n, "taanydɔr", "taanydɔri̱"],
  [10n ** 9n, "bi̱li̱öön", "bi̱li̱ööni̱"],
  [10n ** 6n, "mi̱li̱öön", "mi̱li̱ööni̱"],
  [1000n, null, null]
];
const MAX = 10n ** 18n - 1n;

// The page picks ki̱th or bathdɔɔr for thousands at random. The AI gets ONE fixed
// form so its answers stay consistent. Change index 0 to 1 to use bathdɔɔr.
const DEFAULT_PICK = THOUSAND_WORDS[0];
const yearPick = DEFAULT_PICK;
let alwaysDang = true;   // same as the "da̱ŋ" box ticked on the page

function below100(n, big = false) {
  if (n <= 10) return words[n];
  if (n <= 19) return "wäl " + words[n - 10];
  const tens = Math.floor(n / 10), unit = n % 10;
  let text = TENS + (big || alwaysDang ? " da̱ŋ " : " ") + words[tens];
  if (unit !== 0) text += " " + AND + " " + words[unit];
  return text;
}

function below1000(n, big = false) {
  if (n < 100) return below100(n, big);
  const hundreds = Math.floor(n / 100), rest = n % 100;
  let text = (hundreds === 1 ? "kuɔ̱r" : "kur") + " " + words[hundreds];
  if (rest !== 0) text += " " + AND + " " + below100(rest, true);
  return text;
}

function toNuer(value, pick = DEFAULT_PICK, big = false) {
  const n = BigInt(value);
  if (n < 0n) {
    const prefix = n === -1n ? "ŋuɔk " : (n >= -19n ? "ŋuɔɔk da̱ŋ " : "ŋuɔɔk ti̱ ");
    return prefix + toNuer(-n, pick);
  }
  if (n < 1000n) return below1000(Number(n), big);
  for (const [limit, sing, plur] of SCALES) {
    if (n < limit) continue;
    const q = n / limit, r = n % limit;
    const one = sing ?? pick.one, many = plur ?? pick.many;
    const prefix = q === 1n ? one : (q < 20n ? many : many + " ti̱");
    let text = prefix + " " + below1000(Number(q), true);
    if (r !== 0n) text += " " + AND + " " + toNuer(r, pick, true);
    return text;
  }
}

function parseBig(raw) {
  const s = raw.trim().replace(/[\s,]/g, "");
  if (!/^-?\d+$/.test(s)) return null;
  const n = BigInt(s);
  return (n > MAX || n < -MAX) ? null : n;
}

function partOfDay(h) {
  for (const [s, e, name] of DAY_PARTS) if (h >= s && h < e) return name;
  return "";
}
function dateText(d) {
  return DAYS[d.getDay()] + ", Cäŋ kä " + below100(d.getDate()) + " kä pay " +
    below100(d.getMonth() + 1) + " ruɔ̱n " + toNuer(d.getFullYear(), yearPick);
}
function timeText(d) {
  let h = d.getHours() % 12;
  if (h === 0) h = 12;
  const m = d.getMinutes();
  let text = "Ɛ thaak " + below100(h);
  if (m !== 0) text += " mi̱ tekɛ " + below100(m);
  return text + " kɛ " + partOfDay(d.getHours());
}
const MONTH_ALT = { 10: "Tio̱p in di̱i̱t" };

function monthText(d) {
  const m = d.getMonth() + 1;
  return "pay " + below100(m) + (MONTH_ALT[m] ? " · " + MONTH_ALT[m] : "");
}

// Other ways of telling the minutes, from the Thok Nɛɛni file
const TO_FROM_MINUTE = 50;   // from this minute to :59 the "to" form is shown

function altTimeText(d) {
  const h12 = x => (x % 12 === 0 ? 12 : x % 12);
  const m = d.getMinutes(), h = h12(d.getHours()), next = h12(d.getHours() + 1);
  if (m === 0) return "Ɛ thaak " + below100(h) + " ɛ gi̱m";
  if (m === 30) return "Ɛ thaa " + below100(h) + " mi̱ te däär";
  if (m >= TO_FROM_MINUTE) return "Ɛ thaak " + below100(h) + " mi̱ wä kä thaa " + below100(next);
  return "";
}

/* ---------- Added for the server ---------- */

const DEFAULT_TZ = process.env.NUER_TIMEZONE || "Africa/Addis_Ababa";

// The server may run in another time zone (Render uses UTC), so read the clock
// for the visitor's time zone and build a Date whose local fields match it.
function zonedNow(timeZone, now = new Date()) {
    let tz = DEFAULT_TZ;
    if (typeof timeZone === "string" && timeZone.length < 60) {
        try { new Intl.DateTimeFormat("en", { timeZone }); tz = timeZone; } catch { /* keep default */ }
    }
    const parts = Object.fromEntries(
        new Intl.DateTimeFormat("en-GB", {
            timeZone: tz, hourCycle: "h23",
            year: "numeric", month: "numeric", day: "numeric",
            hour: "numeric", minute: "numeric", second: "numeric"
        }).formatToParts(now).filter(p => p.type !== "literal").map(p => [p.type, Number(p.value)])
    );
    return {
        tz,
        date: new Date(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second)
    };
}

// English number words: "one hundred", "twenty-five", "two thousand and twenty six", "a million".
const EN_SMALL = {
    zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
    ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
    seventeen: 17, eighteen: 18, nineteen: 19,
    twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90
};
const EN_SCALE = {
    thousand: 1000n, million: 10n ** 6n, billion: 10n ** 9n,
    trillion: 10n ** 12n, quadrillion: 10n ** 15n
};

// Reads English number words in a message and returns the numbers as BigInt.
function wordNumbersIn(text) {
    const tokens = String(text || "").toLowerCase().replace(/[-,]/g, " ")
        .split(/[^a-z]+/).filter(Boolean);
    const out = [];
    let total = 0n, group = 0, has = false, lastScale = null, pendingAnd = false;

    const flush = () => {
        if (has) out.push(total + BigInt(group));
        total = 0n; group = 0; has = false; lastScale = null; pendingAnd = false;
    };

    for (let i = 0; i < tokens.length; i++) {
        const w = tokens[i], next = tokens[i + 1];
        const isNum = w in EN_SMALL || w === "hundred" || w in EN_SCALE;

        // "a hundred", "a thousand"
        if (w === "a" && !has && (next === "hundred" || next in EN_SCALE)) { group = 1; has = true; continue; }
        // "and" only inside a number: "one hundred and five"
        if (w === "and" && has && next && (next in EN_SMALL)) { pendingAnd = true; continue; }

        if (!isNum) { flush(); continue; }

        if (w in EN_SMALL) {
            const v = EN_SMALL[w], low = group % 100;
            // "one two" are two numbers; "twenty one" is one number
            const joins = !has || low === 0 || (low >= 20 && low % 10 === 0 && v >= 1 && v <= 9);
            if (has && !joins) flush();
            group += v; has = true;
        } else if (w === "hundred") {
            if (!has) { group = 1; has = true; }
            if (group >= 100) { flush(); group = 1; has = true; }
            group *= 100;
        } else {
            const s = EN_SCALE[w];
            if (!has) { group = 1; has = true; }
            if (lastScale !== null && s >= lastScale) { flush(); group = 1; has = true; }
            total += BigInt(group) * s; group = 0; lastScale = s;
        }
    }
    flush();
    return out.filter(n => n <= MAX);
}

// Numbers in the user's message, as digits or English words (max 10).
function numbersIn(text) {
    const found = [];
    const add = n => { if (n !== null && !found.some(x => x === n) && found.length < 10) found.push(n); };
    for (const m of String(text || "").matchAll(/(?<![\d.])\d[\d,]*(?!\.\d)/g)) {
        add(parseBig(m[0].replace(/,+$/, "")));
    }
    for (const n of wordNumbersIn(text)) add(n);
    return found;
}

// Text added to the AI's system instruction on every request.
function buildNuerContext({ message = "", timeZone, now = new Date() } = {}) {
    const { tz, date } = zonedNow(timeZone, now);
    const lines = [];

    lines.push("NUER NUMBERS AND DATE/TIME");
    lines.push("Use the exact Nuer forms below. Never invent number, day, month or time words.");
    lines.push("");
    lines.push(`Right now (${tz}):`);
    lines.push(`- Date: ${dateText(date)}`);
    lines.push(`- Time: ${timeText(date)}`);
    const alt = altTimeText(date);
    if (alt) lines.push(`- Another way to say the time: ${alt}`);
    lines.push(`- Day: ${DAYS[date.getDay()]}; month: ${monthText(date)}; part of day: ${partOfDay(date.getHours())}`);
    lines.push("");
    lines.push("Digits 0-10: " + words.map((w, i) => `${i}=${w}`).join(", "));
    lines.push("Weekdays (Sunday first): " + DAYS.join(", "));
    lines.push("Examples of how bigger numbers are built (generated by the app):");
    for (const n of [11, 20, 25, 100, 134, 1000, 2026, 1500000]) {
        lines.push(`- ${n} = ${toNuer(n)}`);
    }

    const nums = numbersIn(message);
    if (nums.length) {
        lines.push("");
        lines.push("Numbers in the user's message, in Nuer (copy these exactly):");
        for (const n of nums) lines.push(`- ${n} = ${toNuer(n)}`);
    }
    return lines.join("\n");
}

export {
    toNuer, parseBig, below100, partOfDay, dateText, timeText, altTimeText,
    monthText, zonedNow, numbersIn, buildNuerContext, DAYS, words
};