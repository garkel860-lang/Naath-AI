#!/usr/bin/env python3
"""Inspect, clean and split nuer-bible.jsonl for training.

Usage:
  python prepare_nuer_bible.py nuer-bible.jsonl --out data
  python prepare_nuer_bible.py nuer-bible.jsonl --out data --english english.jsonl

english.jsonl (optional): one JSON object per line with "id" (same keys as the
Nuer file, e.g. "REV.21.3") and "text" (the English verse). When given, the
script also writes parallel Nuer/English pairs for translation training.

Outputs in --out:
  train.jsonl, val.jsonl, test.jsonl   (monolingual: id, book_id, text)
  *_pairs.jsonl                        (only with --english: id, nuer, english)
  report.txt                           (stats and any problems found)

Splits are made BY BOOK so the test set measures real generalization instead
of memorized verses.
"""
import argparse
import json
import random
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path


def clean(s: str) -> str:
    s = unicodedata.normalize("NFC", s)
    return " ".join(s.split())


def read_jsonl(path, problems):
    rows = []
    with open(path, encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            line = line.strip()
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError as e:
                problems.append(f"line {n}: invalid JSON ({e})")
    return rows


def split_books(book_sizes, val_frac, test_frac, seed):
    """Assign whole books to val/test until each reaches its verse fraction."""
    total = sum(book_sizes.values())
    books = sorted(book_sizes)
    random.Random(seed).shuffle(books)
    assign, val_n, test_n = {}, 0, 0
    for b in books:
        size = book_sizes[b]
        if test_n < test_frac * total and size <= test_frac * total * 2:
            assign[b], test_n = "test", test_n + size
        elif val_n < val_frac * total and size <= val_frac * total * 2:
            assign[b], val_n = "val", val_n + size
        else:
            assign[b] = "train"
    return assign


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("input")
    ap.add_argument("--out", default="data")
    ap.add_argument("--english", help="optional jsonl with id,text for parallel pairs")
    ap.add_argument("--val-frac", type=float, default=0.05)
    ap.add_argument("--test-frac", type=float, default=0.05)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--min-chars", type=int, default=5)
    args = ap.parse_args()

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    problems = []
    rows = read_jsonl(args.input, problems)

    seen, kept = set(), []
    stats = Counter()
    for r in rows:
        text = clean(r.get("text") or "")
        vid = r.get("id")
        if not vid:
            stats["missing_id"] += 1
            continue
        if len(text) < args.min_chars:
            stats["empty_or_too_short"] += 1
            continue
        if vid in seen:
            stats["duplicate_id"] += 1
            continue
        seen.add(vid)
        kept.append({"id": vid, "book_id": r.get("book_id") or vid.split(".")[0], "text": text})

    book_sizes = Counter(r["book_id"] for r in kept)
    assign = split_books(book_sizes, args.val_frac, args.test_frac, args.seed)
    parts = defaultdict(list)
    for r in kept:
        parts[assign[r["book_id"]]].append(r)

    for name in ("train", "val", "test"):
        with open(out / f"{name}.jsonl", "w", encoding="utf-8") as f:
            for r in parts[name]:
                f.write(json.dumps(r, ensure_ascii=False) + "\n")

    pair_counts = {}
    if args.english:
        eng = {}
        for r in read_jsonl(args.english, problems):
            if r.get("id") and r.get("text"):
                eng[r["id"]] = clean(r["text"])
        for name in ("train", "val", "test"):
            n = 0
            with open(out / f"{name}_pairs.jsonl", "w", encoding="utf-8") as f:
                for r in parts[name]:
                    if r["id"] in eng:
                        f.write(json.dumps({"id": r["id"], "nuer": r["text"], "english": eng[r["id"]]},
                                           ensure_ascii=False) + "\n")
                        n += 1
            pair_counts[name] = n
        unmatched = len(kept) - sum(pair_counts.values())
        if unmatched:
            problems.append(f"{unmatched} Nuer verses had no English match (check versification/ID format)")

    lengths = sorted(len(r["text"]) for r in kept)
    chars = Counter(ch for r in kept for ch in r["text"] if ord(ch) > 127)
    lines = [
        f"input rows: {len(rows)}",
        f"kept verses: {len(kept)}",
        f"dropped: {dict(stats)}",
        f"books: {len(book_sizes)}",
        f"split (verses): " + ", ".join(f"{k}={len(v)}" for k, v in parts.items()),
        f"split (books): " + ", ".join(
            f"{k}={sorted(b for b, a in assign.items() if a == k)}" for k in ("val", "test")),
    ]
    if lengths:
        lines.append(f"verse length chars: min={lengths[0]} median={lengths[len(lengths)//2]} max={lengths[-1]}")
    if pair_counts:
        lines.append(f"parallel pairs: {pair_counts}")
    lines.append("non-ASCII characters (check for stray or inconsistent forms):")
    lines.append("  " + "  ".join(f"{c}(U+{ord(c):04X}):{n}" for c, n in chars.most_common(40)))
    if problems:
        lines.append("PROBLEMS:")
        lines += [f"  {p}" for p in problems[:50]]
    report = "\n".join(lines)
    (out / "report.txt").write_text(report, encoding="utf-8")
    print(report)


if __name__ == "__main__":
    main()
