"""Produce a commit-addressed result from the three independent CI jobs."""
import csv
import json
from pathlib import Path
import re
import statistics
import sys


def measure(rows, *, examples=False):
    excluded = {"NO_OUTPUT", "NO_PLAY"} if examples else {"BUILD"}
    valid = {"PASS", "COMPILE", "IMPORT", "TRAP", "TIMEOUT", "INVALID", "MISMATCH", "PANIC"}
    if any(row["result"] not in valid | excluded for row in rows):
        raise ValueError("unrecognized benchmark status")
    eligible = [r for r in rows if r["result"] not in excluded]
    passed = [r for r in eligible if r["result"] == "PASS"]
    sizes = sorted(int(r["wasm_bytes"]) for r in passed)
    if not sizes or sizes[0] < 8:
        raise ValueError("missing Wasm sizes")
    return dict(total=len(rows), eligible=len(eligible), passed=len(passed),
                medianBytes=statistics.median(sizes), minBytes=min(sizes),
                maxBytes=max(sizes), sumBytes=sum(sizes))


def read_csv(path):
    with path.open(encoding="utf-8", newline="") as f:
        rows = list(csv.DictReader(f))
    if len({tuple(list(row.values())[:2]) for row in rows}) != len(rows):
        raise ValueError(f"duplicate IDs in {path.name}")
    return rows


def summarize(folder, sha):
    if not re.fullmatch("[a-f0-9]{40}", sha):
        raise ValueError("expected a full compiler SHA")
    rows = read_csv(folder / "testdir.csv")
    summary = {"schema": 1, "sha": sha, "go": "go1.26.0"}
    if len(rows) != 1487:
        raise ValueError("expected the Go 1.26.0 run and compile recipes")
    for key, total, eligible in (("run", 1006, 946), ("compile", 481, 476)):
        result = measure([r for r in rows if r["recipe"] == key])
        if result["total"] != total or result["eligible"] != eligible:
            raise ValueError(f"incomplete {key} report")
        summary[key] = result
    examples = measure(read_csv(folder / "examples.csv"), examples=True)
    if examples["total"] != 672 or examples["eligible"] != 610:
        raise ValueError("incomplete examples report")
    summary["examples"] = examples
    items = json.loads((folder / "packages.json").read_text())
    if len(items) != len(set(p["name"] for p in items)) or not items:
        raise ValueError("invalid package list")
    summary["packages"] = dict(total=len(items), passed=sum(p["result"] == "pass" for p in items),
                               items=items)
    return summary


if __name__ == "__main__":
    root = Path(sys.argv[1])
    result = summarize(root, sys.argv[2])
    (root / "summary.json").write_text(json.dumps(result, indent=2) + "\n")
    for key in ("run", "compile", "examples", "packages"):
        s = result[key]
        print(f"{key} {s['passed']}/{s.get('eligible', s['total'])}")
