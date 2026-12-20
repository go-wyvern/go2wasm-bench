"""Produce a commit-addressed result from the independent CI jobs."""
import csv
from collections import Counter
import json
import math
from pathlib import Path
import re
import statistics
import sys


def measure(rows, *, examples=False, allow_no_passes=False):
    excluded = {"NO_OUTPUT", "NO_PLAY"} if examples else {"BUILD"}
    valid = {"PASS", "COMPILE", "IMPORT", "TRAP", "TIMEOUT", "INVALID", "MISMATCH", "PANIC"}
    if any(row["result"] not in valid | excluded for row in rows):
        raise ValueError("unrecognized benchmark status")
    eligible = [r for r in rows if r["result"] not in excluded]
    passed = [r for r in eligible if r["result"] == "PASS"]
    sizes = sorted(int(r["wasm_bytes"]) for r in passed)
    if (not sizes and not allow_no_passes) or (sizes and sizes[0] < 8):
        raise ValueError("missing Wasm sizes")
    result = dict(total=len(rows), eligible=len(eligible), passed=len(passed),
                  medianBytes=statistics.median(sizes) if sizes else None,
                  minBytes=min(sizes, default=None), maxBytes=max(sizes, default=None), sumBytes=sum(sizes))
    # Old archives lack the column. Never interpret missing measurements as zero.
    if rows and "run_ns" in rows[0]:
        times = []
        for row in rows:
            raw = row["run_ns"]
            if row["result"] == "PASS" and (examples or row["recipe"] == "run"):
                if not re.fullmatch(r"[0-9]+", raw or "") or int(raw) <= 0:
                    raise ValueError("expected positive integer run_ns on a passing run")
                times.append(int(raw))
            elif raw != "":
                raise ValueError("unexpected run_ns on a non-run or failed case")
        if times:
            result["medianRunMs"] = statistics.median(times) / 1_000_000
    return result


def read_csv(path):
    with path.open(encoding="utf-8", newline="") as f:
        rows = list(csv.DictReader(f))
    if len({tuple(list(row.values())[:2]) for row in rows}) != len(rows):
        raise ValueError(f"duplicate IDs in {path.name}")
    return rows


def measure_stdlib(path):
    """Count all public js/wasm packages, including unavailable imports."""
    with path.open(encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream)
        if reader.fieldnames != ["package", "result", "wasm_bytes", "run_ns"]:
            raise ValueError("invalid stdlib header")
        rows = list(reader)
    if len(rows) != 176 or len({row["package"] for row in rows}) != 176:
        raise ValueError("expected 176 distinct standard library packages")
    items, sizes, times = [], [], []
    for row in rows:
        name, status = row["package"], row["result"]
        size, ns = row["wasm_bytes"], row["run_ns"]
        if (None in row or None in row.values() or
                not re.fullmatch(r"[a-z][a-z0-9]*(/[a-z][a-z0-9]*)*", name) or
                {"builtin", "cmd", "internal", "vendor"}.intersection(name.split("/"))):
            raise ValueError("invalid public standard library package")
        item = dict(package=name, result=status, bytes=None, runMs=None)
        if size and not re.fullmatch(r"[0-9]+", size):
            raise ValueError("invalid stdlib wasm_bytes")
        if status == "PASS":
            if not size or int(size) <= 0 or not re.fullmatch(r"[0-9]+", ns) or not 0 < int(ns) < 2**63:
                raise ValueError("expected positive stdlib wasm_bytes and run_ns")
            sizes.append(int(size))
            times.append(int(ns))
            item.update(bytes=int(size), runMs=int(ns) / 1_000_000)
        elif status not in ("UNAVAILABLE", "FAIL") or ns:
            raise ValueError("invalid stdlib status or unexpected timing")
        items.append(item)
    return dict(total=len(items), eligible=len(items), passed=len(times),
                unavailable=sum(i["result"] == "UNAVAILABLE" for i in items),
                failed=sum(i["result"] == "FAIL" for i in items),
                medianRunMs=statistics.median(times) / 1_000_000 if times else None,
                medianBytes=statistics.median(sizes) if sizes else None, items=items)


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
    original = read_csv(folder / "examples.csv")
    examples = measure(original, examples=True)
    if examples["total"] != 672 or examples["eligible"] != 610:
        raise ValueError("incomplete examples report")
    summary["examples"] = examples
    extra_file = folder / "examples-extra.csv"
    if extra_file.exists():
        rows = read_csv(extra_file)
        ids = {(row["package"], row["example"]) for row in original}
        if any(not row["package"] or not row["example"].startswith("Example")
               or (row["package"], row["example"]) in ids or "run_ns" not in row for row in rows):
            raise ValueError("invalid or overlapping extra example")
        summary["examplesExtra"] = measure(rows, examples=True, allow_no_passes=True)
        summary["examplesExtra"]["outcomes"] = dict(Counter(row["result"] for row in rows))
    items = json.loads((folder / "packages.json").read_text())
    if len(items) != len(set(p["name"] for p in items)) or not items:
        raise ValueError("invalid package list")
    if "medianRunMs" in summary["run"] or "medianRunMs" in examples or any("runMs" in p for p in items):
        for item in items:
            if item["result"] == "pass":
                ms = item.get("runMs")
                if type(ms) not in (int, float) or not math.isfinite(ms) or ms <= 0:
                    raise ValueError("expected positive runMs on a passing package")
            elif "runMs" in item:
                raise ValueError("unexpected runMs on a failed package")
    summary["packages"] = dict(total=len(items), passed=sum(p["result"] == "pass" for p in items),
                               items=items)
    if (folder / "stdlib.csv").exists():
        summary["stdlib"] = measure_stdlib(folder / "stdlib.csv")
    return summary


if __name__ == "__main__":
    root = Path(sys.argv[1])
    result = summarize(root, sys.argv[2])
    (root / "summary.json").write_text(json.dumps(result, indent=2) + "\n")
    for key in ("run", "compile", "examples", "examplesExtra", "packages", "stdlib"):
        if key not in result:
            continue
        s = result[key]
        print(f"{key} {s['passed']}/{s.get('eligible', s['total'])}")
