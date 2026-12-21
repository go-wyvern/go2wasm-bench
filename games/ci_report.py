"""Validate raw Chromium shards before publishing one commit's compact SPX report."""
from contextlib import redirect_stdout
import csv
import json
import os
from pathlib import Path
import sys
from statistics import median

from report import MANIFEST, index, merge, module

ROUNDS = ("", "-2", "-3")


def join(parts, name, ids, previous=None):
    reports = [json.loads((part / (name + ".json")).read_text()) for part in parts]
    if previous is not None:
        for part, report in zip(parts, reports):
            # A duplicated shard must not get counted as a second replay.
            # measure.cjs emits UTC ISO timestamps once per browser launch.
            if report["measuredAt"] <= previous.get(part, ""):
                raise ValueError(f"{part.name}: duplicate or out-of-order replay rounds")
            previous[part] = report["measuredAt"]
    rows = [row for r in reports for row in r.pop("games")]
    measured = min([r.pop("measuredAt") for r in reports])
    if any(r != reports[0] for r in reports):
        raise ValueError(f"{name}: inconsistent Chrome versions, modules or settings across shards")
    games = index({"games": rows}, ids, name)
    return dict(reports[0], measuredAt=measured, games=[games[key] for key in ids])


def replay_medians(reports):
    """Select an actual trial per engine. FPS, elapsed time, UPS and GC stay paired."""
    if len(reports) != len(ROUNDS):
        raise ValueError("expected three paired replay rounds")
    games = []
    for rows in zip(*(r["games"] for r in reports), strict=True):
        game = dict(rows[0], runtime={})
        games.append(game)
        if any(r["id"] != game["id"] or r["replay"] != game["replay"] for r in rows[1:]):
            raise ValueError(f"{game['id']}: replay changed across rounds")
        for engine in ("ixgo", "go2wasm"):
            runs = [r["runtime"][engine] for r in rows]
            valid = [r for r in runs if r["status"] == "ok"]
            if any(r["buffer"] != [480, 360] or r["renderer"] != valid[0]["renderer"]
                   or "logicHz" not in r or (engine == "go2wasm" and "gcCycles" not in r)
                   for r in valid):
                raise ValueError(f"{game['id']} {engine}: inconsistent replay diagnostics")
            if len(valid) != len(runs):
                # Never report the best remaining sample after a failed replay.
                chosen = next(r for r in runs if r["status"] != "ok")
            else:
                chosen = dict(sorted(runs, key=lambda r: r["fps"])[1],
                              fpsSamples=[r["fps"] for r in runs])
            game["runtime"][engine] = chosen
    config = dict(reports[0]["runtimeConfig"], repetitions=len(ROUNDS))
    return dict(reports[0], games=games, runtimeConfig=config)


def combine(folder, sha, run_id, attempt):
    payload = folder / "payload"
    build = payload / "build"
    compiled_path = payload / "compiled.json"
    if not compiled_path.is_file():
        # The original Host/Guest builder keeps all build products under the
        # uploaded payload/build directory. Accept the historical top-level
        # location as well so the report always consumes that exact artifact.
        compiled_path = build / "compiled.json"
    compiled = json.loads(compiled_path.read_text())
    if compiled["go2wasm"] != sha:
        raise ValueError("unexpected compiler revision")

    def parts(hz):
        paths = sorted((folder / "parts").glob(f"spx-part-{sha}-{hz}-*"))
        if not paths:
            raise ValueError(f"no {hz} Hz browser shards")
        return paths

    with MANIFEST.open(newline="") as f:
        ids = [r["id"] for r in csv.DictReader(f) if r["suite"] == "favorite"]
    browser = join(parts(60), "browser", ids)
    for key, name in (("compiler", "ispx.wasm"), ("ixcompiler", "ixcompiler.wasm")):
        if module(build / name)["sha256"] != browser[key + "SHA256"]:
            raise ValueError(f"browser did not load the expected {key}")

    previous = {"ixgo": {}, "go2wasm": {}}

    # The reusable workflow checks out the bench revision in the report job.
    # When supplied, this binds the self-reported provenance to that checkout
    # instead of accepting a stale or locally fabricated bench SHA.
    bench_sha = os.environ.get("SPX_BENCH_SHA")
    if bench_sha is not None and (len(bench_sha) != 40 or any(c not in "0123456789abcdef" for c in bench_sha)):
        raise ValueError("invalid SPX_BENCH_SHA")

    def measure(hz, suffix):
        left, right = (join(parts(hz), name + suffix, ids, previous[name]) for name in ("ixgo", "go2wasm"))
        if right["player"] != "native":
            raise ValueError("expected a direct SPX host")
        for player in (left, right):
            if (player["platform"] != "linux" or player["protocol"] != "spx-input-replay-v1"
                    or player["headless"] is not True
                    or player.get("diagnostic") or player["viewport"] != {"width": 480, "height": 360}):
                raise ValueError("unexpected SPX run configuration")
        for a, b in zip(left["games"], right["games"]):
            if (not a.get("input") or a["input"] != b.get("input")
                    or a["input"]["fixedTimestep"] != 1 / hz):
                raise ValueError(f"{a['id']}: missing or mismatched {hz} Hz replay")
        return merge(compiled, left, right, payload / "web", build, browser, bench_sha)

    # Verify every raw trial before selecting medians, including both outliers.
    report = replay_medians([measure(60, suffix) for suffix in ROUNDS])
    base = replay_medians([measure(30, suffix) for suffix in ROUNDS])
    for game, original in zip(report["games"], base["games"]):
        base_input, new_input = original["replay"], game["replay"]
        if (new_input["frames"] - 2 != 2 * (base_input["frames"] - 2)
                or new_input["firstTick"] != base_input["firstTick"] * 2
                or new_input.get("confirmTick", 0) != base_input.get("confirmTick", 0) * 2
                or game["id"] != original["id"]):
            raise ValueError("mismatched 30 and 60 Hz sampling windows")
        game.update(replay30=original["replay"], runtime30=original["runtime"])
    report["runtimeConfig"].update(runner="github-actions", runId=run_id, attempt=attempt,
                                   workload="gameplay-v2", measuredAt30=base["runtimeConfig"]["measuredAt"])
    return report


def summarize(report):
    rows = report["browserCompile"]["games"]
    print("### SPX ·", report["go2wasm"])
    print(f"\n{len(rows)} Favorite games · {report['browserCompile']['browser']} · maxFPS 90 "
          "· median of three full replays, with range\n")
    print("| Measurement | ixgo | go2wasm |")
    print("| --- | ---: | ---: |")
    print("| Median browser build |", *(f"{median(g[k] for g in rows):.2f} ms |"
                                        for k in ("ixgoMs", "wasmMs")))
    for hz, field in ((60, "runtime"), (30, "runtime30")):
        group = [g[field] for g in report["games"]]
        for engine in ("ixgo", "go2wasm"):
            if not any(r[engine]["status"] == "ok" for r in group):
                raise ValueError(f"no valid {hz} Hz {engine} samples")
        print(f"| {hz} Hz replay · valid |", *(f"{sum(r[k]['status']=='ok' for r in group)}/{len(group)} |"
                                                 for k in ("ixgo", "go2wasm")))
    print("\n| Game | Replay | Player | Median FPS (min–max) | SPX UPS | Speed | Activity/s |")
    print("| --- | --- | --- | ---: | ---: | ---: | ---: |")
    for g in report["games"]:
        for hz, field in ((60, "runtime"), (30, "runtime30")):
            for engine, run in g[field].items():
                if run["status"] != "ok":
                    print(f"| {g['id']} | {hz} Hz | {engine} | {run['status']} | — | — | — |")
                else:
                    activity = f"{run['activityHz']:.2f}" if "activityHz" in run else "—"
                    rates = run["fpsSamples"]
                    print(f"| {g['id']} | {hz} Hz | {engine} | {run['fps']:.2f} "
                          f"({min(rates):.2f}–{max(rates):.2f}) | {run['logicHz']:.2f} | "
                          f"{run['simulationSpeed']:.2f}× | {activity} |")


if __name__ == "__main__":
    root = Path(sys.argv[1])
    result = combine(root, sys.argv[2], int(os.environ["GITHUB_RUN_ID"]), int(os.environ["GITHUB_RUN_ATTEMPT"]))
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary, redirect_stdout(summary):
        summarize(result)
    (root / "games.json").write_text(json.dumps(result, allow_nan=False, separators=(",", ":")) + "\n")
