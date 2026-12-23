"""Validate raw Chromium shards before publishing one commit's compact SPX report."""
from contextlib import redirect_stdout
import csv
import hashlib
import json
import os
from pathlib import Path
import sys
from statistics import median

from report import MANIFEST, index, merge, module
from session import forward_guest
from ci_games import selection
from publication import compilation_passed, fps_passed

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
                # FPS and update time can rank the three runs differently.
                # Keep the frame breakdown intact and normalize each trial separately.
                chosen = dict(sorted(runs, key=lambda r: r["fps"])[1],
                              fpsSamples=[r["fps"] for r in runs],
                              updateMsSamples=[r["updateMeanMs"] * r["frames"] / r["updates"] for r in runs])
            game["runtime"][engine] = chosen
    config = dict(reports[0]["runtimeConfig"], repetitions=len(ROUNDS))
    return dict(reports[0], games=games, runtimeConfig=config)


def combine(folder, sha, run_id, attempt, *, local=False):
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

    directory = folder / "parts"
    parts = sorted(directory.glob(f"spx-part-{sha}-60-*"))
    # download-artifact extracts a single pattern match directly into path.
    # Multiple matches each get their own directory. Never mix both layouts.
    if (directory / "browser.json").is_file():
        if parts:
            raise ValueError("mixed flat and nested browser shards")
        parts = [directory]
    if not parts:
        raise ValueError("no 60 Hz browser shards")

    with MANIFEST.open(newline="") as f:
        ids = [r["id"] for r in csv.DictReader(f) if r["suite"] == "favorite"]
    if "provenance" in compiled:
        reviewed, _ = selection()
        ids = [row["id"] for row in reviewed]
        if compiled["provenance"].get("ciGames") != ids:
            raise ValueError("CI selection differs from the pinned local reviews")
    browser = join(parts, "browser", ids)
    if browser.get("protocol") != "paired-ispx-v1":
        raise ValueError("expected paired ispx browser measurements")
    for key, name in (("compiler", "ispx.wasm"), ("ixgoHost", "ixgo/ispx.wasm")):
        if module(build / name)["sha256"] != browser[key + "SHA256"]:
            raise ValueError(f"browser did not load the expected {key}")

    previous = {"ixgo": {}, "go2wasm": {}}
    game_js = (payload / "web/game.js").read_bytes()
    ixgo_js = hashlib.sha256(game_js).hexdigest()
    go2wasm_js = hashlib.sha256(forward_guest(game_js.decode()).encode()).hexdigest()

    # The reusable workflow checks out the bench revision in the report job.
    # When supplied, this binds the self-reported provenance to that checkout
    # instead of accepting a stale or locally fabricated bench SHA.
    bench_sha = os.environ.get("SPX_BENCH_SHA")
    if bench_sha is not None and (len(bench_sha) != 40 or any(c not in "0123456789abcdef" for c in bench_sha)):
        raise ValueError("invalid SPX_BENCH_SHA")

    def measure(suffix):
        left, right = (join(parts, name + suffix, ids, previous[name]) for name in ("ixgo", "go2wasm"))
        if right["player"] != "native":
            raise ValueError("expected a direct SPX host")
        if left.get("gameJSSHA256") != ixgo_js or right.get("gameJSSHA256") != go2wasm_js:
            raise ValueError("unexpected game.js for ixgo or go2wasm")
        for player in (left, right):
            if (player["platform"] != (sys.platform if local else "linux") or player["protocol"] != "spx-input-replay-v1"
                    or player["headless"] is not True
                    or player.get("diagnostic") or player["viewport"] != {"width": 480, "height": 360}):
                raise ValueError("unexpected SPX run configuration")
        for a, b in zip(left["games"], right["games"]):
            if (not a.get("input") or a["input"] != b.get("input")
                    or a["input"]["fixedTimestep"] != 1 / 60):
                raise ValueError(f"{a['id']}: missing or mismatched 60 Hz replay")
        return merge(compiled, left, right, payload / "web", build, browser, bench_sha)

    # Verify every raw trial before selecting medians, including both outliers.
    report = replay_medians([measure(suffix) for suffix in ROUNDS])
    config = report["runtimeConfig"]
    config["workload"] = "gameplay-v3"
    if local:
        config["runner"] = "local-chrome"
    else:
        config.update(runner="github-actions", runId=run_id, attempt=attempt)
    return report


def summarize(report):
    rows = report["browserCompile"]["games"]
    print("### SPX ·", report["go2wasm"])
    source = report["provenance"]
    print(f"\nHost from go-wyvern/spx@{source['spxSHA']} · Web {source['spxVersion']} · "
          f"bench {source['benchSHA']} · Host SHA-256 `{source['host']['sha256']}`")
    print(f"\n{len(rows)} Favorite games · {report['browserCompile']['browser']} · maxFPS 90 "
          "· median of three full replays, with range\n")
    print("| Measurement | ixgo | go2wasm |")
    print("| --- | ---: | ---: |")
    scopes = [("Compile only", "Ms")]
    first = report["browserCompile"]["protocol"] == "paired-ispx-v1"
    if first:
        scopes.append(("Compiler setup (diagnostic)", "PrepareMs"))
    for title, suffix in scopes:
        print(f"| {title} |", *(f"{median(g[k+suffix] for g in rows):.2f} ms |"
                                for k in ("ixgo", "wasm")))
    group = [g["runtime"] for g in report["games"]]
    for engine in ("ixgo", "go2wasm"):
        if not any(r[engine]["status"] == "ok" for r in group):
            raise ValueError(f"no valid 60 Hz {engine} samples")
    print("| 60 Hz replay · valid |", *(f"{sum(r[k]['status']=='ok' for r in group)}/{len(group)} |"
                                      for k in ("ixgo", "go2wasm")))
    passed = sum(r["go2wasm"]["status"] == r["ixgo"]["status"] == "ok"
                 and fps_passed(r["go2wasm"]["fps"], r["ixgo"]["fps"]) for r in group)
    if first:
        passed_build = sum(compilation_passed(g) for g in rows)
        print(f"\nPure compile < ixgo · {passed_build}/{len(rows)} games")
    print(f"\n60 Hz · go2wasm ≥ 55 FPS and (≥ ixgo or > 58 FPS) · {passed}/{len(group)} games")
    print("\n| Game | Replay | Player | Median FPS (min–max) | SPX UPS | Speed | Activity/s |")
    print("| --- | --- | --- | ---: | ---: | ---: | ---: |")
    for g in report["games"]:
        for engine, run in g["runtime"].items():
            if run["status"] != "ok":
                print(f"| {g['id']} | 60 Hz | {engine} | {run['status']} | — | — | — |")
            else:
                activity = f"{run['activityHz']:.2f}" if "activityHz" in run else "—"
                rates = run["fpsSamples"]
                print(f"| {g['id']} | 60 Hz | {engine} | {run['fps']:.2f} "
                      f"({min(rates):.2f}–{max(rates):.2f}) | {run['logicHz']:.2f} | "
                      f"{run['simulationSpeed']:.2f}× | {activity} |")


if __name__ == "__main__":
    root = Path(sys.argv[1])
    result = combine(root, sys.argv[2], int(os.environ["GITHUB_RUN_ID"]), int(os.environ["GITHUB_RUN_ATTEMPT"]))
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary, redirect_stdout(summary):
        summarize(result)
    (root / "games.json").write_text(json.dumps(result, allow_nan=False, separators=(",", ":")) + "\n")
