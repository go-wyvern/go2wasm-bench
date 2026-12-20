"""Validate raw Chromium shards before publishing one commit's compact SPX report."""
from contextlib import redirect_stdout
import csv
import json
import os
from pathlib import Path
import sys
from statistics import median

from report import MANIFEST, index, merge, module, runtime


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
                or player["warmupMs"] != 1000 or player["windowMs"] != 3000):
            raise ValueError("unexpected SPX run configuration")

    # Keep missing recordings distinct from failed playbacks. Validate the raw
    # intervals before discarding them, just like the replay path in report.py.
    inputs = set(json.loads(Path(__file__).with_name("browser").joinpath("inputs.json").read_text()))
    inputs.add("30746682")
    idle = {}
    for a, b in zip(left["games"], right["games"]):
        key = a["id"]
        if bool(a.get("input")) != (key in inputs) or a.get("input") != b.get("input"):
            raise ValueError(f"{key}: missing or mismatched replay")
        if key not in inputs:
            idle[key] = {"ixgo": runtime(a, "ok", False), "go2wasm": runtime(b, "ok", True)}
            a["status"] = b["status"] = "no_replay"
    report = merge(compiled, left, right, payload / "web", build, browser)
    for game in report["games"]:
        if game["id"] in idle:
            game["idle"] = idle[game["id"]]
    config = report["runtimeConfig"]
    config.update(runner="github-actions", runId=run_id, attempt=attempt)
    report["idleConfig"] = dict(config, warmupMs=1000, windowMs=3000)
    del report["idleConfig"]["protocol"]
    return report


def summarize(report):
    rows = report["browserCompile"]["games"]
    print("### SPX ·", report["go2wasm"])
    print(f"\n{len(rows)} Favorite games · {report['browserCompile']['browser']} · maxFPS 90\n")
    print("| Measurement | ixgo | go2wasm |")
    print("| --- | ---: | ---: |")
    print("| Median browser build |", *(f"{median(g[k] for g in rows):.2f} ms |"
                                        for k in ("ixgoMs", "wasmMs")))
    for mode, label in (("runtime", "SPX replay"), ("idle", "No input")):
        group = [g[mode] for g in report["games"] if ("replay" in g) == (mode == "runtime")]
        print("|", label, "· valid FPS |", *(f"{sum(r[k]['status']=='ok' for r in group)}/{len(group)} |"
                                            for k in ("ixgo", "go2wasm")))
        for engine in ("ixgo", "go2wasm"):
            if group and not any(r[engine]["status"] == "ok" for r in group):
                raise ValueError(f"no valid {engine} {mode} samples")


if __name__ == "__main__":
    root = Path(sys.argv[1])
    result = combine(root, sys.argv[2], int(os.environ["GITHUB_RUN_ID"]), int(os.environ["GITHUB_RUN_ATTEMPT"]))
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary, redirect_stdout(summary):
        summarize(result)
    (root / "games.json").write_text(json.dumps(result, allow_nan=False, separators=(",", ":")) + "\n")
