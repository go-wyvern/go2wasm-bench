"""Validate raw Chromium shards before publishing one commit's compact SPX report."""
from contextlib import redirect_stdout
import csv
import json
import os
from pathlib import Path
import sys
from statistics import median

from report import MANIFEST, index, merge, module


def join(parts, name, ids):
    reports = [json.loads((part / (name + ".json")).read_text()) for part in parts]
    rows = [row for r in reports for row in r.pop("games")]
    measured = min([r.pop("measuredAt") for r in reports])
    if any(r != reports[0] for r in reports):
        raise ValueError(f"{name}: inconsistent Chrome versions, modules or settings across shards")
    games = index({"games": rows}, ids, name)
    return dict(reports[0], measuredAt=measured, games=[games[key] for key in ids])


def combine(folder, sha, run_id, attempt):
    payload = folder / "payload"
    build = payload / "build"
    compiled = json.loads((payload / "compiled.json").read_text())
    if compiled["go2wasm"] != sha:
        raise ValueError("unexpected compiler revision")
    parts = sorted((folder / "parts").glob("spx-part-" + sha + "-*"))
    if not parts:
        raise ValueError("no browser shards")
    with MANIFEST.open(newline="") as f:
        ids = [r["id"] for r in csv.DictReader(f) if r["suite"] == "favorite"]
    browser, left, right = (join(parts, name, ids) for name in ("browser", "ixgo", "go2wasm"))
    for key in ("compiler", "ixcompiler"):
        if module(build / (key + ".wasm"))["sha256"] != browser[key + "SHA256"]:
            raise ValueError(f"browser did not load the expected {key}")
    for player in (left, right):
        if (player["platform"] != "linux" or player["protocol"] != "spx-input-replay-v1"
                or player.get("diagnostic") or player["viewport"] != {"width": 480, "height": 360}):
            raise ValueError("unexpected SPX run configuration")

    # Both players must see the same input, including the measurement
    # window and any pre-game browser prompt. Never substitute an idle run.
    for a, b in zip(left["games"], right["games"]):
        if not a.get("input") or a["input"] != b.get("input"):
            raise ValueError(f"{a['id']}: missing or mismatched replay")
    report = merge(compiled, left, right, payload / "web", build, browser)
    report["runtimeConfig"].update(runner="github-actions", runId=run_id, attempt=attempt,
                                   workload="gameplay-v1")
    return report


def summarize(report):
    rows = report["browserCompile"]["games"]
    print("### SPX ·", report["go2wasm"])
    print(f"\n{len(rows)} Favorite games · {report['browserCompile']['browser']} · maxFPS 90\n")
    print("| Measurement | ixgo | go2wasm |")
    print("| --- | ---: | ---: |")
    print("| Median browser build |", *(f"{median(g[k] for g in rows):.2f} ms |"
                                        for k in ("ixgoMs", "wasmMs")))
    group = [g["runtime"] for g in report["games"]]
    print("| SPX replay · valid FPS |", *(f"{sum(r[k]['status']=='ok' for r in group)}/{len(group)} |"
                                         for k in ("ixgo", "go2wasm")))
    for engine in ("ixgo", "go2wasm"):
        if not any(r[engine]["status"] == "ok" for r in group):
            raise ValueError(f"no valid {engine} samples")
        for game in report["games"]:
            row = game["runtime"][engine]
            if row["status"] != "ok":
                print(f"\n{game['id']} · {engine} · {row['status']}")


if __name__ == "__main__":
    root = Path(sys.argv[1])
    result = combine(root, sys.argv[2], int(os.environ["GITHUB_RUN_ID"]), int(os.environ["GITHUB_RUN_ATTEMPT"]))
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary, redirect_stdout(summary):
        summarize(result)
    (root / "games.json").write_text(json.dumps(result, allow_nan=False, separators=(",", ":")) + "\n")
