#!/usr/bin/env python3
"""Nuer word checker: flags words that your fine-tuned Nuer model finds very unlikely.

It does NOT fix anything and it is NOT proof of a mistake. A flagged word is a hint for a
native speaker (or for Gemini to revise). Correct but rare words can be flagged too.

Run the test FIRST, then decide whether the checker is worth using:

  # 1. Synthetic test: put typos into correct held-out sentences, see if they get flagged
  python nuer_checker.py typo-test --adapter nuer-lora-final --source test_pairs.jsonl --field nuer --kind dialogue

  # 2. Real test (the one that matters): Gemini answers with the wrong words marked by you
  python nuer_checker.py eval --adapter nuer-lora-final --labeled gemini_labeled.jsonl
  #    gemini_labeled.jsonl: one JSON per line, {"text": "<Gemini's Nuer>", "wrong": ["word1", "word2"]}

  # 3. Use it
  python nuer_checker.py check --adapter nuer-lora-final --text "Kä cu ..." --threshold 9.5 --metric max
  python nuer_checker.py check --adapter nuer-lora-final --file answers.txt --threshold 9.5 --metric max --json

Use HELD-OUT text for step 1 (test_pairs.jsonl or the test books), never training text: the model has
memorised its training words, which would make the checker look better than it is.

How it works: each sentence is written as "Thok Nath: <sentence>", the same format as stage 1 training.
For every word the model gives a surprise score in nats (higher = more unlikely given the words before it):
  sum = surprise of all pieces of the word added up,  max = surprise of its most surprising piece.
"""
import argparse
import json
import random
import re
import sys
import unicodedata
from collections import defaultdict

PREFIX = "Thok Nath:"
# stripped from word edges for display. "/" is NOT stripped: it is part of Nuer spelling (/ciɛ).
PUNCT = ".,;:!?\u201c\u201d\u2018\u2019\"()[]\u2026"
WORD_RE = re.compile(r"\S+")


def norm(s):
    return unicodedata.normalize("NFC", s)


# ---------------------------------------------------------------- words and scoring

def split_words(sentence):
    """-> [(core, raw_start, raw_end)]; core = word without edge punctuation, spans are character offsets."""
    out = []
    for m in WORD_RE.finditer(sentence):
        core = m.group().strip(PUNCT)
        if core:
            out.append((core, m.start(), m.end()))
    return out


def aggregate(words, offsets, surprisals, shift):
    """Give each word the surprise of the tokens that end inside it.

    offsets: (start, end) character span of each token in the prefixed text; surprisals: one per token;
    shift: length of the prefix, so offset - shift is the position inside the sentence.
    A token is assigned by its LAST character, so a token like ' Kä' (leading space) goes to the word.
    Returns [(core, sum, max, n_tokens)].
    """
    per = [[] for _ in words]
    for (s, e), sp in zip(offsets, surprisals):
        if e <= s:
            continue
        last = e - 1 - shift
        if last < 0:
            continue
        for i, (_, ws, we) in enumerate(words):
            if ws <= last < we:
                per[i].append(sp)
                break
    return [(w[0], sum(v), (max(v) if v else 0.0), len(v)) for w, v in zip(words, per)]


class Scorer:
    """Loads the base model plus your LoRA adapter. score(sentence) -> [(word, sum, max, n_tokens)]."""

    def __init__(self, adapter, base=None, device=None):
        import torch
        from peft import PeftConfig, PeftModel
        from transformers import AutoModelForCausalLM, AutoTokenizer
        self.torch = torch
        base = base or PeftConfig.from_pretrained(adapter).base_model_name_or_path
        self.device = device or ("cuda" if torch.cuda.is_available() else "cpu")
        dtype = torch.float16 if self.device == "cuda" else torch.float32
        self.tok = AutoTokenizer.from_pretrained(base)
        model = AutoModelForCausalLM.from_pretrained(base, torch_dtype=dtype)
        model = PeftModel.from_pretrained(model, adapter)
        self.model = model.to(self.device).eval()
        print(f"loaded {base} + {adapter} on {self.device}", file=sys.stderr)

    def score(self, sentence):
        torch = self.torch
        sentence = norm(sentence)
        words = split_words(sentence)
        if not words:
            return []
        text = PREFIX + " " + sentence
        enc = self.tok(text, return_offsets_mapping=True, truncation=True, max_length=512)
        ids = torch.tensor([enc["input_ids"]], device=self.device)
        with torch.no_grad():
            logits = self.model(ids).logits[0].float()
        logp = torch.log_softmax(logits[:-1], dim=-1)
        surprisal = (-logp.gather(1, ids[0, 1:, None])[:, 0]).tolist()   # tokens 1..n-1
        return aggregate(words, enc["offset_mapping"][1:], surprisal, len(PREFIX) + 1)


def metric_value(row, metric):
    return row[1] if metric == "sum" else row[2]


def check_sentence(scorer, sentence, threshold, metric="max"):
    """Use this from your own code (e.g. after Gemini answers)."""
    rows = scorer.score(sentence)
    words = [{"word": r[0], "score": round(metric_value(r, metric), 2),
              "flagged": threshold is not None and metric_value(r, metric) > threshold} for r in rows]
    return {"sentence": sentence, "metric": metric, "threshold": threshold,
            "words": words, "flagged": [w["word"] for w in words if w["flagged"]]}


# ---------------------------------------------------------------- statistics

def auc(pos, neg):
    """Chance that a random wrong word scores higher than a random correct word (0.5 = useless, 1 = perfect)."""
    if not pos or not neg:
        return float("nan")
    vals = sorted([(v, 1) for v in pos] + [(v, 0) for v in neg], key=lambda x: x[0])
    ranks = [0.0] * len(vals)
    i = 0
    while i < len(vals):
        j = i
        while j + 1 < len(vals) and vals[j + 1][0] == vals[i][0]:
            j += 1
        for k in range(i, j + 1):
            ranks[k] = (i + j) / 2 + 1
        i = j + 1
    rank_pos = sum(r for r, (_, lab) in zip(ranks, vals) if lab == 1)
    n1, n0 = len(pos), len(neg)
    return (rank_pos - n1 * (n1 + 1) / 2) / (n1 * n0)


def threshold_at(neg, percentile):
    s = sorted(neg)
    return s[min(len(s) - 1, int(percentile / 100 * (len(s) - 1)))]


def operating_table(pos, neg):
    lines, last = [], None
    for p in (90, 95, 97.5, 99):
        thr = threshold_at(neg, p)
        if thr == last:          # tied scores: do not print the same threshold twice
            continue
        last = thr
        rec =sum(v > thr for v in pos) / len(pos)
        fa = sum(v > thr for v in neg) / len(neg)
        lines.append(f"    threshold {thr:6.2f}: catches {rec:5.1%} of wrong words, "
                     f"flags {fa:5.1%} of correct words (~{fa * 10:.1f} false flags per 10-word sentence)")
    return "\n".join(lines)


# ---------------------------------------------------------------- synthetic typos

def _clusters(word):
    """Letters together with the marks on them: 'ji̱n' -> ['j', 'i̱', 'n']."""
    out = []
    for c in word:
        if unicodedata.combining(c) and out:
            out[-1] += c
        else:
            out.append(c)
    return out


def corrupt(word, rng):
    """Make one typical Nuer-style mistake. Returns (new_word, kind) or None if none fits."""
    nfd = unicodedata.normalize("NFD", word)
    kinds = []
    if "\u0331" in nfd:
        kinds.append("drop dot-below mark")
    if "\u0308" in nfd:
        kinds.append("drop diaeresis")
    if any(c in word for c in "ɛɔŋɣƐƆŊƔ"):
        kinds.append("special letter -> plain letter")
    cl = _clusters(word)
    if len(cl) >= 3:
        kinds += ["delete a letter", "swap two letters", "double a letter"]
    rng.shuffle(kinds)
    for kind in kinds:
        if kind == "drop dot-below mark":
            new = norm(nfd.replace("\u0331", ""))
        elif kind == "drop diaeresis":
            new = norm(nfd.replace("\u0308", ""))
        elif kind == "special letter -> plain letter":
            table = {"ɛ": "e", "ɔ": "o", "ŋ": "n", "ɣ": "g", "Ɛ": "E", "Ɔ": "O", "Ŋ": "N", "Ɣ": "G"}
            spots = [i for i, c in enumerate(word) if c in table]
            i = rng.choice(spots)
            new = word[:i] + table[word[i]] + word[i + 1:]
        elif kind == "delete a letter":
            i = rng.randrange(len(cl))
            new = "".join(cl[:i] + cl[i + 1:])
        elif kind == "swap two letters":
            pairs = [a for a in range(len(cl) - 1) if cl[a] != cl[a + 1]]
            if not pairs:
                continue
            a = rng.choice(pairs)
            new = "".join(cl[:a] + [cl[a + 1], cl[a]] + cl[a + 2:])
        else:  # double a letter
            i = rng.randrange(len(cl))
            new = "".join(cl[:i + 1] + [cl[i]] + cl[i + 1:])
        new = norm(new)
        if new != word and len(new) >= 2:
            return new, kind
    return None


def load_sentences(path, field, kind, n, seed):
    seen, out = set(), []
    with open(path, encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            r = json.loads(line)
            if kind and r.get("kind") != kind:
                continue
            s = norm(r.get(field) or "").strip()
            if s and s not in seen and 4 <= len(s.split()) <= 25:
                seen.add(s)
                out.append(s)
    random.Random(seed).shuffle(out)
    return out[:n]


def run_typo_test(scorer, sentences, seed=0):
    rng = random.Random(seed)
    data = {"sum": {"pos": [], "neg": [], "pairs": [], "by_kind": defaultdict(list)},
            "max": {"pos": [], "neg": [], "pairs": [], "by_kind": defaultdict(list)}}
    used = 0
    for s in sentences:
        words = split_words(s)
        cands = [i for i, (c, _, _) in enumerate(words) if len(c) >= 3 and any(ch.isalpha() for ch in c)]
        rng.shuffle(cands)
        made = None
        for i in cands:
            res = corrupt(words[i][0], rng)
            if res:
                made = (i, res)
                break
        if not made:
            continue
        i, (new_word, kind) = made
        core, rs, re_ = words[i]
        bad_sentence = s[:rs] + s[rs:re_].replace(core, new_word, 1) + s[re_:]
        clean = scorer.score(s)
        bad = scorer.score(bad_sentence)
        if len(clean) != len(bad) or i >= len(bad):
            continue
        used += 1
        for m, mi in (("sum", 1), ("max", 2)):
            d = data[m]
            d["neg"] += [r[mi] for r in clean]
            d["pos"].append(bad[i][mi])
            d["pairs"].append(bad[i][mi] > clean[i][mi])
            d["by_kind"][kind].append(bad[i][mi])
    return used, data


def format_typo_report(used, data):
    lines = [f"Typo test on {used} held-out sentences (one typo put into each).",
             "Question: does the model find the typo more surprising than correct words?", ""]
    for m in ("sum", "max"):
        d = data[m]
        if not d["pos"]:
            continue
        lines.append(f"metric = {m}")
        lines.append(f"  AUC {auc(d['pos'], d['neg']):.3f}   (0.5 = useless, 0.9+ = strong)")
        lines.append(f"  typo scored higher than the correct word it came from: {sum(d['pairs']) / len(d['pairs']):.1%}")
        lines.append(operating_table(d["pos"], d["neg"]))
        thr = threshold_at(d["neg"], 95)
        lines.append("  caught at the 95% threshold, by kind of typo:")
        for kind, vals in sorted(d["by_kind"].items()):
            lines.append(f"    {kind:34s} n={len(vals):3d}  caught {sum(v > thr for v in vals) / len(vals):5.1%}")
        lines.append("")
    lines.append("Read this honestly: typos in correct held-out text are the EASY test. "
                 "The real test is `eval` on Gemini's own answers.")
    return "\n".join(lines)


# ---------------------------------------------------------------- real test (labelled Gemini answers)

def run_eval(scorer, path):
    data = {"sum": {"pos": [], "neg": []}, "max": {"pos": [], "neg": []}}
    false_alarms, missed, warnings = [], [], []
    with open(path, encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            if not line.strip():
                continue
            r = json.loads(line)
            text = norm(r["text"])
            wrong = {norm(w).strip(PUNCT) for w in r.get("wrong", [])}
            rows = scorer.score(text)
            found = set()
            for row in rows:
                label = "pos" if row[0] in wrong else "neg"
                if label == "pos":
                    found.add(row[0])
                data["sum"][label].append(row[1])
                data["max"][label].append(row[2])
                (missed if label == "pos" else false_alarms).append((row[2], row[0], text))
            for w in wrong - found:
                warnings.append(f"line {n}: marked wrong word '{w}' not found in the sentence")
    lines = [f"Real test on {path}: {len(data['max']['pos'])} wrong words, {len(data['max']['neg'])} correct words", ""]
    for m in ("sum", "max"):
        d = data[m]
        if not d["pos"] or not d["neg"]:
            lines.append(f"metric = {m}: need both wrong and correct words to score")
            continue
        lines.append(f"metric = {m}")
        lines.append(f"  AUC {auc(d['pos'], d['neg']):.3f}   (0.5 = useless, 0.9+ = strong)")
        lines.append(operating_table(d["pos"], d["neg"]))
        lines.append("")
    false_alarms.sort(reverse=True)
    missed.sort()
    lines.append("Correct words it would flag first (false alarms, metric=max):")
    lines += [f"  {sc:5.2f}  {w}   in: {t[:70]}" for sc, w, t in false_alarms[:10]]
    lines.append("Wrong words it was least suspicious of (missed, metric=max):")
    lines += [f"  {sc:5.2f}  {w}   in: {t[:70]}" for sc, w, t in missed[:10]]
    lines += warnings[:20]
    return "\n".join(lines)


# ---------------------------------------------------------------- command line

def show(result):
    words, parts = result["words"], []
    for w in words:
        parts.append(f"[[{w['word']}]]" if w["flagged"] else w["word"])
    print(" ".join(parts))
    for w in words:
        if w["flagged"]:
            print(f"    flagged: {w['word']}  (score {w['score']})")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("check", "typo-test", "eval"):
        p = sub.add_parser(name)
        p.add_argument("--adapter", required=True, help="folder of the unzipped LoRA adapter, e.g. nuer-lora-final")
        p.add_argument("--base", help="base model name (default: read from the adapter)")
        p.add_argument("--out", help="also write the report to this file")
    c = sub.choices["check"]
    c.add_argument("--text")
    c.add_argument("--file", help="text file, one sentence per line")
    c.add_argument("--threshold", type=float, help="flag words scoring above this (get it from the tests)")
    c.add_argument("--metric", choices=["max", "sum"], default="max")
    c.add_argument("--json", action="store_true")
    t = sub.choices["typo-test"]
    t.add_argument("--source", required=True, help="held-out jsonl, e.g. test_pairs.jsonl or test.jsonl")
    t.add_argument("--field", default="text", help='field with the Nuer text ("nuer" in pairs files)')
    t.add_argument("--kind", help='only rows of this kind, e.g. dialogue (pairs files only)')
    t.add_argument("--n", type=int, default=300)
    t.add_argument("--seed", type=int, default=0)
    e = sub.choices["eval"]
    e.add_argument("--labeled", required=True)
    args = ap.parse_args()

    scorer = Scorer(args.adapter, args.base)
    if args.cmd == "typo-test":
        sents = load_sentences(args.source, args.field, args.kind, args.n, args.seed)
        report = format_typo_report(*run_typo_test(scorer, sents, args.seed))
    elif args.cmd == "eval":
        report = run_eval(scorer, args.labeled)
    else:
        if args.file:
            sents = [l.strip() for l in open(args.file, encoding="utf-8") if l.strip()]
        elif args.text:
            sents = [args.text]
        else:
            sys.exit("give --text or --file")
        results = [check_sentence(scorer, s, args.threshold, args.metric) for s in sents]
        if args.json:
            report = json.dumps(results, ensure_ascii=False, indent=2)
        else:
            for r in results:
                show(r)
            report = None
    if report:
        print(report)
        if args.out:
            with open(args.out, "w", encoding="utf-8") as f:
                f.write(report)


if __name__ == "__main__":
    main()
