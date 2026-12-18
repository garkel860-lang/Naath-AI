#!/usr/bin/env python3
"""Turn the Nuer/English record file into clean train/val/test sentence pairs.

Usage:
  python prepare_pairs.py nuer-pairs.jsonl --out pairs

Each input record has a "text" field holding several lines in one of these layouts
(the "[Section: ...]" header line is skipped):
  dialogue / sentence pairs   English | Nuer
  sentence bank               7. English - Nuer.
  vocabulary                  English term: X Nuer Singular: Y Nuer Plural: Z ...
  paradigm                    Nuer: ... | English: ...

Outputs in --out:
  train_pairs.jsonl, val_pairs.jsonl, test_pairs.jsonl   (fields: id, nuer, english, kind, group)
  pairs_report.txt   counts, how groups were formed, duplicates/leaks removed, unparsed lines

How the split works
  Whole GROUPS are held out, so the test set measures real learning, not memorized frames.
  - dialogue / sentence bank / word lists: one group per record (a whole dialogue is held out)
  - paradigm: one group per grammar category if the categories are small enough; if they are
    huge (a few categories hold most pairs) it falls back to one group per record, because
    otherwise val/test could never be filled. Force a choice with --paradigm-group.
  Pairs in train that share a Nuer or English side with val/test are removed (no leaks).

Balance
  Paradigm sentences can be 90% of the data. --max-train-per-kind (default paradigm=3000)
  randomly keeps at most that many training pairs of a kind, and --max-eval-per-kind
  (default 150) keeps val/test balanced across kinds. Use 0 to switch a cap off.
"""
import argparse
import json
import random
import re
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

LABELS = ["English term", "Nuer Singular", "Nuer Plural",
          "Genitive/Locative (Singular)", "Genitive/Locative (Plural)",
          "Unique Locative (Singular)"]
LABEL_RE = re.compile("(" + "|".join(re.escape(l) for l in LABELS) + "):")
PARADIGM_RE = re.compile(r"^Nuer:\s*(.+?)\s*\|\s*English:\s*(.+)$")
NUMBERED_RE = re.compile(r"^\d+\.\s*(.+?)\s+-\s+(.+)$")


def norm(s):
    return " ".join(unicodedata.normalize("NFC", s).split())


def parse_line(line):
    """Return a list of (english, nuer, kind), or None if the line is not understood."""
    m = PARADIGM_RE.match(line)
    if m:
        return [(m.group(2), m.group(1), "paradigm")]
    if line.startswith("English term:"):
        parts = LABEL_RE.split(line)          # ["", label, value, label, value, ...]
        d = {parts[i]: parts[i + 1].strip() for i in range(1, len(parts) - 1, 2)}
        term = d.get("English term")
        out = []
        if term and d.get("Nuer Singular"):
            out.append((term, d["Nuer Singular"], "word"))
        if term and d.get("Nuer Plural"):
            out.append((f"{term} (plural)", d["Nuer Plural"], "word"))
        return out or None
    m = NUMBERED_RE.match(line)
    if m:
        return [(m.group(1), m.group(2), "sentence_bank")]
    if " | " in line:
        en, nu = line.split(" | ", 1)
        return [(en, nu, "dialogue")]
    return None


def repair_blocks(items):
    """Fix dialogues written as an English block followed by a Nuer block.

    Layout:  E1 / E2 / E3 / "E4 | N1" / N2 / N3 / N4
    The first Nuer line got glued to the last English line with a '|'. When the number of plain
    lines before the '|' line equals the number after it, the pairs are E1-N1 ... E4-N4 in order.
    Anything that does not fit this exact shape is left alone (reported as not understood).
    """
    out, i, fixed = [], 0, 0
    while i < len(items):
        if items[i][0] == "raw":
            j = i
            while j < len(items) and items[j][0] == "raw":
                j += 1
            a = j - i
            if j < len(items) and items[j][0] == "ok" and items[j][1][0][2] == "dialogue":
                k = j + 1
                while k < len(items) and items[k][0] == "raw":
                    k += 1
                if a >= 1 and a == k - (j + 1):
                    en_list = [items[x][1] for x in range(i, j)] + [items[j][1][0][0]]
                    nu_list = [items[j][1][0][1]] + [items[x][1] for x in range(j + 1, k)]
                    for en, nu in zip(en_list, nu_list):
                        out.append(("fixed", [(en, nu, "dialogue")], None))
                    fixed += 1
                    i = k
                    continue
        out.append(items[i])
        i += 1
    return out, fixed


def group_by(pairs, key):
    g = defaultdict(list)
    for p in pairs:
        g[p[key]].append(p)
    return g


def split_groups(groups, val_frac, test_frac, seed):
    """groups: {group: [pairs]} -> {group: 'train'|'val'|'test'}; whole groups only."""
    total = sum(len(v) for v in groups.values())
    names = sorted(groups)
    random.Random(seed).shuffle(names)
    assign, val_n, test_n = {}, 0, 0
    for g in names:
        n = len(groups[g])
        if len(groups) >= 5 and test_n < test_frac * total and n <= test_frac * total * 2:
            assign[g], test_n = "test", test_n + n
        elif len(groups) >= 5 and val_n < val_frac * total and n <= val_frac * total * 2:
            assign[g], val_n = "val", val_n + n
        else:
            assign[g] = "train"
    return assign


def parse_caps(text):
    caps = {}
    for item in filter(None, (text or "").split(",")):
        k, _, v = item.partition("=")
        caps[k.strip()] = int(v)
    return caps


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("input")
    ap.add_argument("--out", default="pairs")
    ap.add_argument("--val-frac", type=float, default=0.05)
    ap.add_argument("--test-frac", type=float, default=0.05)
    ap.add_argument("--paradigm-group", choices=["auto", "category", "id"], default="auto")
    ap.add_argument("--max-train-per-kind", default="paradigm=3000",
                    help='e.g. "paradigm=3000,word=500"; empty = no caps')
    ap.add_argument("--max-eval-per-kind", type=int, default=150)
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    rng = random.Random(args.seed)
    bad_json, unparsed, records = [], [], 0
    type_counts, seen = Counter(), set()
    dup_removed = 0
    by_kind = defaultdict(list)
    notes = []
    repaired, check_lines, unparsed_full = [], [], []

    with open(args.input, encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            if not line.strip():
                continue
            try:
                rec = json.loads(line)
            except json.JSONDecodeError as e:
                bad_json.append(f"line {n}: {e}")
                continue
            records += 1
            type_counts[rec.get("content_type", "?")] += 1
            rid = rec.get("id", f"rec{n}")
            lines = [l.strip() for l in (rec.get("text") or "").split("\n") if l.strip()]
            if lines and lines[0].startswith("[Section:"):
                lines = lines[1:]
            items = []
            for ln in lines:
                parsed = parse_line(ln)
                items.append(("ok", parsed, ln) if parsed else ("raw", ln))
            if rec.get("content_type") == "dialogue":
                items, fixed = repair_blocks(items)
                if fixed:
                    repaired.append(rid)
            for it in items:
                if it[0] == "raw":
                    unparsed.append(f"{rid} ({rec.get('content_type', '?')}): {it[1][:90]}")
                    unparsed_full.append((rid, rec.get("content_type", "?"), it[1]))
                    continue
                parsed, ln = it[1], it[2]
                for en, nu, kind in parsed:
                    en, nu = norm(en), norm(nu)
                    if not en or not nu:
                        unparsed.append(f"{rid}: (empty side) {(ln or en)[:90]}")
                        continue
                    if (nu, en) in seen:
                        dup_removed += 1
                        continue
                    seen.add((nu, en))
                    if it[0] == "fixed":
                        check_lines.append(f"{rid}\n  English: {en}\n  Nuer   : {nu}")
                    by_kind[kind].append({"id": rid, "nuer": nu, "english": en, "kind": kind,
                                          "cat": rec.get("category", rid)})

    splits = {"train": [], "val": [], "test": []}
    group_info = []
    for kind, pairs in by_kind.items():
        key = "id"
        if kind == "paradigm" and args.paradigm_group != "id":
            by_cat = group_by(pairs, "cat")
            target = args.test_frac * len(pairs)
            fits = len(by_cat) >= 10 and max(len(v) for v in by_cat.values()) <= 2 * target
            if args.paradigm_group == "category" or fits:
                key = "cat"
            else:
                notes.append(
                    f"paradigm: its {len(by_cat)} categories are too few/large to hold out whole "
                    f"(largest has {max(len(v) for v in by_cat.values())} pairs), so groups are single "
                    f"records instead. Test sentences are NEW records, but their grammar category may "
                    f"also appear in train. Use --paradigm-group category to force strict category holdout.")
        for p in pairs:
            p["group"] = p[key]
        groups = group_by(pairs, "group")
        assign = split_groups(groups, args.val_frac, args.test_frac, args.seed)
        if len(groups) < 5:
            notes.append(f"{kind}: only {len(groups)} group(s), all put in train (no val/test)")
        for g, ps in groups.items():
            splits[assign[g]].extend(ps)
        group_info.append(f"{kind}: {len(groups)} groups by {'category' if key == 'cat' else 'record'}, "
                          f"largest {max(len(v) for v in groups.values())} pairs")

    # remove leaks: train pairs sharing a Nuer or English side with val/test
    held_nuer = {p["nuer"] for s in ("val", "test") for p in splits[s]}
    held_en = {p["english"] for s in ("val", "test") for p in splits[s]}
    before = len(splits["train"])
    splits["train"] = [p for p in splits["train"]
                       if p["nuer"] not in held_nuer and p["english"] not in held_en]
    leaks = before - len(splits["train"])

    # balance
    before_caps = {s: Counter(p["kind"] for p in rows) for s, rows in splits.items()}
    caps = parse_caps(args.max_train_per_kind)
    for s in splits:
        rng.shuffle(splits[s])
    kept = defaultdict(int)
    capped = {s: [] for s in splits}
    for s, rows in splits.items():
        for p in rows:
            limit = caps.get(p["kind"], 0) if s == "train" else args.max_eval_per_kind
            if limit and kept[(s, p["kind"])] >= limit:
                continue
            kept[(s, p["kind"])] += 1
            capped[s].append(p)
    splits = capped

    for name, rows in splits.items():
        with open(out / f"{name}_pairs.jsonl", "w", encoding="utf-8") as f:
            for r in rows:
                r = {k: v for k, v in r.items() if k != "cat"}
                f.write(json.dumps(r, ensure_ascii=False) + "\n")

    lines = [
        f"records read: {records}  (content types: {dict(type_counts)})",
        f"pairs written: train={len(splits['train'])} val={len(splits['val'])} test={len(splits['test'])}",
        f"exact duplicate pairs removed: {dup_removed}",
        f"train pairs removed as leaks (same Nuer or English as val/test): {leaks}",
        "groups: " + "; ".join(group_info),
    ]
    for s in ("train", "val", "test"):
        after = Counter(p["kind"] for p in splits[s])
        lines.append(f"  {s}: before balancing {dict(before_caps[s])} -> written {dict(after)}")
    lines += [f"NOTE {n}" for n in notes]
    lines.append(f"dialogues re-paired from an English block + Nuer block: {len(repaired)} "
                 f"({', '.join(repaired[:15])}{'...' if len(repaired) > 15 else ''}) "
                 f"-> please read repaired_pairs_check.txt")
    (out / "repaired_pairs_check.txt").write_text("\n".join(check_lines), encoding="utf-8")
    if bad_json:
        lines += ["INVALID JSON LINES:"] + [f"  {b}" for b in bad_json[:20]]
    lines.append(f"lines not understood: {len(unparsed)}  "
                 f"(by content type: {dict(Counter(c for _, c, _ in unparsed_full))}) "
                 f"-> full list in unparsed_lines.txt")
    grouped = defaultdict(list)
    for rid, ctype, ln in unparsed_full:
        grouped[(rid, ctype)].append(ln)
    dump = []
    for (rid, ctype), lns in sorted(grouped.items(), key=lambda kv: (kv[0][1], kv[0][0])):
        dump.append(f"==== {rid}  [{ctype}]  {len(lns)} line(s)")
        dump += [f"  {l}" for l in lns]
        dump.append("")
    (out / "unparsed_lines.txt").write_text("\n".join(dump), encoding="utf-8")
    by_rec = Counter(u.split(":")[0] for u in unparsed)
    lines.append("  records with most unparsed lines: " + ", ".join(f"{r} x{c}" for r, c in by_rec.most_common(10)))
    lines += [f"  {u}" for u in unparsed[:25]]
    report = "\n".join(lines)
    (out / "pairs_report.txt").write_text(report, encoding="utf-8")
    print(report)


if __name__ == "__main__":
    main()