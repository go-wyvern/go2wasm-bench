#!/usr/bin/env python3
"""Join the full compiler and browser reports, verifying the measured Wasm files."""

import argparse
import csv
import hashlib
import json
import math
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from browser_builds import HEAP_FIELDS, check_heap, check_material_pixels, validate_builds

MANIFEST = Path(__file__).resolve().parents[1] / "corpus" / "manifest.csv"
ORIGINAL = "f754641d26c249e465500d67d48cf6b9f66e6bc810fc8b1af2d96d7e9e0a976f"
SPX_REVISION = Path(__file__).with_name("spx-revision").read_text().strip()
IXGO_SPX_REVISION = Path(__file__).with_name("ixgo-spx-revision").read_text().strip()
ORIGINAL_ARCHITECTURE = "original-spx-host-guest-v1"
ORIGINAL_HOST_PACKAGES = frozenset({
    "github.com/goplus/spx/v4",
    "github.com/goplus/spx/v4/pkg/scratchcompat",
})
ORIGINAL_ARTIFACT_FILES = frozenset({
    "native.js", "javascript.js", "compiler.worker.js", "compare.js",
    "compare.worker.js", "original-host.js", "ixgo/ispx.wasm", "ixgo/wasm_exec.js",
})


def module(path, *sources):
    """Verify both the build on disk and every reported byte count and digest."""
    data = path.read_bytes()
    if not data.startswith(b"\0asm\x01\0\0\0"):
        raise ValueError(f"{path}: expected a Wasm module")
    digest = hashlib.sha256(data).hexdigest()
    for record, prefix in sources:
        if record[prefix + "Bytes"] != len(data) or record[prefix + "SHA256"] != digest:
            raise ValueError(f"{path}: {prefix} size or SHA-256 differs from browser report")
    return {"bytes": len(data), "sha256": digest}


def index(report, ids, label):
    rows = {game["id"]: game for game in report["games"]}
    if len(rows) != len(report["games"]) or rows.keys() != set(ids):
        raise ValueError(f"{label}: expected one row for every Favorite game")
    return rows


def positive(value):
    return type(value) in (int, float) and math.isfinite(value) and value > 0


def artifact(path):
    data = path.read_bytes()
    return {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def original_provenance(compiled, build, bench_sha=None):
    """Bind original-package results to the checkout and actual build inputs."""
    provenance = compiled.get("provenance", {})
    if (provenance.get("architecture") != ORIGINAL_ARCHITECTURE
            or provenance.get("compilerSHA") != compiled["go2wasm"]
            or not re.fullmatch("[a-f0-9]{40}", provenance.get("benchSHA", ""))
            or (bench_sha is not None and provenance["benchSHA"] != bench_sha)
            or not re.fullmatch("[a-f0-9]{40}", SPX_REVISION)
            or provenance.get("spxSHA") != SPX_REVISION
            or provenance.get("spxRepository") != "go-wyvern/spx"
            or provenance.get("ixgoSpxRepository") != "goplus/spx"
            or provenance.get("ixgoSpxSHA") != IXGO_SPX_REVISION
            or provenance.get("ixgoBuildPath") != "cmd/ispx/build.sh --base"
            or provenance.get("ixgoGoVersion") != "go1.26.5"
            or provenance.get("spxVersion") != "v4.0.4"
            or provenance.get("hostBuildPath") != "cmd/ispx/build.sh --go2wasm"
            or set(provenance.get("hostPackages", [])) != ORIGINAL_HOST_PACKAGES
            or set(provenance.get("hostBuildTags", [])) != {"go2wasm_wide", "ispx_bench"}
            or not positive(provenance.get("hostCompileMS"))
            or not all(isinstance(provenance.get(k), str) and provenance[k].strip()
                       for k in ("buildCommand", "goVersion", "compileTimingScope"))):
        raise ValueError("expected the validated original-SPX compiler and bench build configuration")
    host = module(build / "ispx.wasm")
    if provenance.get("host") != host:
        raise ValueError("original-SPX Host size or SHA-256 differs from build provenance")
    for game in compiled["games"]:
        if game.get("xgoStatus") != "ok":
            continue
        source = artifact(build / (game["id"] + ".go"))
        if source != {"bytes": game.get("goBytes"), "sha256": game.get("goSHA256")}:
            raise ValueError(f"{game['id']}: generated Go differs from build provenance")
        if game.get("wasmStatus") == "ok":
            guest = module(build / (game["id"] + ".wasm"))
            if guest != {"bytes": game.get("wasmBytes"), "sha256": game.get("wasmSHA256")}:
                raise ValueError(f"{game['id']}: Guest differs from build provenance")
    files = provenance.get("artifactFiles", {})
    if not isinstance(files, dict) or files.keys() != ORIGINAL_ARTIFACT_FILES:
        raise ValueError("original-SPX build provenance is missing runtime artifacts")
    for name, expected in files.items():
        if artifact(build / name) != expected:
            raise ValueError("original-SPX runtime artifact differs from build provenance: " + str(name))
    return dict(provenance)


def runtime(row, compiled, replacement):
    status = row["status"]
    if not isinstance(status, str) or not re.fullmatch("[a-z_]+", status):
        raise ValueError(f"{row['id']}: invalid runtime status")
    if status != "ok":
        # Never turn a failed run's partial counters into a frame-rate sample.
        return {"status": status}
    if compiled != "ok":
        raise ValueError(f"{row['id']}: runtime success without a successful build")
    counters = ["frames", "updates"]
    # Archived reports can include the old dispatcher counter.
    if replacement and "guestUpdates" in row:
        counters.append("guestUpdates")
    if (any(type(row[k]) is not int or row[k] <= 0 for k in counters)
            or row["maxFPS"] != 90 or not positive(row["elapsedMs"]) or not positive(row["fps"])
            or not math.isclose(row["fps"], 1000 * row["frames"] / row["elapsedMs"],
                                abs_tol=0.05, rel_tol=0)):
        raise ValueError(f"{row['id']}: invalid FPS sample")
    intervals = row["intervals"]
    replay = row.get("input")
    count = row["frames"] if replay else row["frames"] - 1
    if replay and (row["firstDraw"] != replay["firstTick"] or row["lastTick"] != replay["frames"] - 2
                   or not math.isclose(sum(intervals), row["elapsedMs"], abs_tol=0.01)):
        raise ValueError(f"{row['id']}: invalid replay window")
    if (not count or len(intervals) != count or row["intervalCount"] != count
            or not all(map(positive, intervals)) or sum(intervals) > row["elapsedMs"] + 0.01):
        raise ValueError(f"{row['id']}: inconsistent inter-frame samples")
    rank = math.ceil(0.9 * count) - 1
    # A high FPS percentile and a high frame-time percentile describe
    # opposite ends of the distribution. Validate each against raw draws.
    if (not math.isclose(row["frameTimeP90Ms"], sorted(intervals)[rank])
            or not math.isclose(row["p90Fps"], sorted(1000 / dt for dt in intervals)[rank])):
        raise ValueError(f"{row['id']}: invalid 90th percentile")
    result = {k: row[k] for k in ["status", "maxFPS", "elapsedMs", "fps", "p90Fps",
                                  "frameTimeP90Ms", "intervalCount", *counters]}
    if replay:
        result.update(firstDraw=row["firstDraw"], lastTick=row["lastTick"])
    if "logicIntervals" in row:
        samples = row["logicIntervals"]
        duration = row["logicElapsedMs"]
        steps = row["updates"]
        if (not replay or steps != row["lastTick"] - row["firstDraw"]
                or count > steps or len(samples) != steps or not all(map(positive, samples))
                or ("guestUpdates" in row and not count <= row["guestUpdates"] <= steps * 2)
                or not positive(duration) or not math.isclose(sum(samples), duration, abs_tol=0.01)
                or not math.isclose(row["logicHz"], 1000 * steps / duration)
                or not math.isclose(row["simulationSpeed"], row["logicHz"] * replay["fixedTimestep"])):
            raise ValueError(f"{row['id']}: inconsistent logic window")
        result.update(logicElapsedMs=duration, logicHz=row["logicHz"], simulationSpeed=row["simulationSpeed"])
        if "activityCount" in row:
            n = row["activityCount"]
            if (row["id"] not in {"30746682", "257"} or type(n) is not int or n < 0
                    or (row["id"] == "257" and n > steps)):
                raise ValueError(f"{row['id']}: invalid observed gameplay count")
            result.update(activityCount=n, activityHz=1000 * n / duration)
    if "updatesMs" in row:
        # This is elapsed time inside the synchronous SPX update, including
        # host calls. The remainder includes rendering, waits and scheduling.
        costs = row["updatesMs"]
        if (len(costs) != row["frames"] or any(type(t) not in (int, float)
                or not math.isfinite(t) or t < 0 for t in costs)):
            raise ValueError(f"{row['id']}: invalid dispatch timing")
        if replay and (sum(costs) > row["elapsedMs"] + .01 or
                       row["updates" if "logicIntervals" in row else "frames"] != row["lastTick"] - row["firstDraw"]):
            raise ValueError(f"{row['id']}: inconsistent draw and update window")
        result.update(updateMeanMs=sum(costs) / len(costs), updateP90Ms=sorted(costs)[math.ceil(.9*len(costs))-1],
                      overBudget=sum(dt > 1000/60 for dt in intervals),
                      buffer=row["buffer"], renderer=row["renderer"])
    if HEAP_FIELDS.intersection(row):
        if not replacement:
            raise ValueError(f"{row['id']}: unexpected heap measurements from ixgo")
        result.update(check_heap(row["id"], row))
    if "materialPixels" in row:
        check_material_pixels(row["materialPixels"])
        result["materialPixels"] = row["materialPixels"]
    if "retry" in row:
        result["retry"] = row["retry"]
    return result


def merge(compiled, original, replacement, web, build, browser, bench_sha=None):
    sha = compiled["go2wasm"]
    if (not re.fullmatch("[a-f0-9]{40}", sha)
            or not positive(compiled.get("compilerCommitTime"))):
        raise ValueError("expected a versioned compiler build with a full SHA and commit time")
    if (browser["browser"] != "Chrome " + original["chrome"]
            or compiled["ixgo"] != original["ixgo"] or replacement["player"] not in ("replacement", "native")
            or any(r["spx"] != "v4.0.4" for r in (compiled, original, replacement))):
        raise ValueError("invalid build count or incompatible SPX releases")
    if original.get("diagnostic") or replacement.get("diagnostic"):
        raise ValueError("diagnostics are excluded from commit measurements")
    replay = original.get("protocol") == "spx-input-replay-v1"
    keys = ["chrome", "platform", "headless", "viewport"]
    if replay:
        keys.append("protocol")
    else:
        keys.extend(("warmupMs", "windowMs"))
        if original.get("protocol") or original.get("warmupMs") != 1000 or original.get("windowMs") != 3000:
            raise ValueError("unknown FPS protocol")
    settings = {k: original[k] for k in keys}
    if original.get("protocol") != replacement.get("protocol") or any(replacement.get(k) != v for k, v in settings.items()):
        raise ValueError("expected matching browser settings and FPS protocol")
    engine = module(web / "engine.wasm", (original, "engine"), (replacement, "engine"))
    ixgo = module(web / "ispx.wasm", (original, "ispx"))
    provenance = original_provenance(compiled, build, bench_sha) if "provenance" in compiled else None
    player_path = build / "ispx.wasm"
    if provenance is None and (build / "ispx-lite.wasm").exists():
        # Preserve historical scene-player reports. New original-package
        # measurements must use the full Host, even if a stale lite file exists.
        player_path = build / "ispx-lite.wasm"
    go2wasm = module(player_path, (replacement, "ispx"))
    if ixgo["sha256"] != ORIGINAL or go2wasm["sha256"] == ORIGINAL:
        raise ValueError("expected original ixgo and replacement go2wasm ispx.wasm")
    if provenance is not None and replacement["player"] != "native":
        raise ValueError("original-SPX measurements require the direct Host/Guest player")
    if provenance is not None:
        for key, name in (("nativeSHA256", "native.js"), ("javascriptSHA256", "javascript.js")):
            if replacement.get(key) != provenance["artifactFiles"][name]["sha256"]:
                raise ValueError("browser did not load the original-SPX runtime artifact: " + name)
    # A direct host owns the whole player. Historical reports recorded
    # the embedded scene separately from the Go toolchain player.
    if replacement["player"] == "native":
        shared = module(player_path, (replacement, "host"))
        if (build / "host.wasm").exists() and (build / "host.wasm").read_bytes() in player_path.read_bytes():
            raise ValueError("native player contains a nested host")
    else:
        shared = module(build / "host.wasm", (replacement, "host"))
        if (build / "host.wasm").read_bytes() not in player_path.read_bytes():
            raise ValueError("player does not contain the measured host")
    hosts = {
        "ixgo": {"status": "ok", **ixgo},
        "go2wasm": {"status": "ok", **go2wasm, "hostBytes": shared["bytes"], "hostSHA256": shared["sha256"]},
    }

    with MANIFEST.open(encoding="utf-8", newline="") as f:
        ids = [r["id"] for r in csv.DictReader(f) if r["suite"] == "favorite"]
    if not ids or len(set(ids)) != len(ids) or not all(re.fullmatch("[0-9]+", key) for key in ids):
        raise ValueError("invalid Favorite manifest")
    if provenance is not None and "ciGames" in provenance:
        selected = provenance["ciGames"]
        if not selected or selected != [key for key in ids if key in selected]:
            raise ValueError("invalid CI selection")
        ids = selected
    index(browser, ids, "browser compiler")
    builds = index(compiled, ids, "compiler")
    left = index(original, ids, "ixgo")
    right = index(replacement, ids, "go2wasm")
    games = []
    for key in ids:
        fields = ("id", "suite", "sourceBytes", "duplicateScripts", "xgoStatus",
                  "goBytes", "goSHA256", "wasmStatus",
                  "wasmReason", "wasmBytes", "xgoMS", "prepareMS", "compileMS",
                  "preparedMS", "nativeIXGoMS")
        game = {k: builds[key][k] for k in fields if k in builds[key]}
        # A row in the paired report requires three successful interpreter builds.
        game["ixgoStatus"] = "ok"
        trial = right[key]
        success = game["wasmStatus"] == "ok"
        if game["suite"] != "favorite" or success != ("wasmBytes" in game):
            raise ValueError(f"{key}: inconsistent compilation result")
        # Archive preparation may fail before the browser obtains the guest.
        measured = "guestBytes" in trial or "guestSHA256" in trial
        if measured and not success:
            raise ValueError(f"{key}: measured a stale guest after a failed build")
        if not measured and trial["status"] not in ("guest_missing", "archive_error"):
            raise ValueError(f"{key}: missing guest measurements")
        if success:
            sources = [(trial, "guest")] if measured else []
            guest = module(build / (key + ".wasm"), *sources)
            if guest["bytes"] != game["wasmBytes"]:
                raise ValueError(f"{key}: guest size differs from compiler report")
            game["wasmSHA256"] = guest["sha256"]
        source = left[key].get("input")
        if source != trial.get("input") or (source and not replay):
            raise ValueError(f"{key}: different replay inputs")
        if replay:
            if source:
                game["replay"] = {k: source[k] for k in ("kind", "sha256", "firstTick", "frames", "fixedTimestep",
                                                          "description", "confirmTick") if k in source}
            elif left[key]["status"] != "no_replay" or trial["status"] != "no_replay":
                raise ValueError(f"{key}: missing replay input")
        game["runtime"] = {
            "ixgo": runtime(left[key], game["ixgoStatus"], False),
            "go2wasm": runtime(trial, game["wasmStatus"], True),
        }
        games.append(game)
    settings.update(maxFPS=90, targetFPS=60, engine=engine,
                    measuredAt={"ixgo": original["measuredAt"], "go2wasm": replacement["measuredAt"]})
    public = {key: compiled[key] for key in ("go", "spx", "ixgo", "go2wasm", "platform",
                                              "compilerCommitTime")}
    result = {**public, "runs": browser["runs"], "targetOrder": "front-to-back", "hosts": hosts,
              "runtimeConfig": settings, "games": games, "browserCompile": browser}
    if provenance is not None:
        result["provenance"] = provenance
    validate_builds(result)
    return result


def publish(folder, report, payload):
    latest = folder / "games.json"
    history = folder / "games-history"
    history.mkdir(exist_ok=True, parents=True)
    if latest.exists():
        previous = json.loads(latest.read_text())
        sha = previous["go2wasm"]
        if not re.fullmatch("[a-f0-9]{40}", sha):
            raise ValueError("invalid previous revision")
        if previous["compilerCommitTime"] > report["compilerCommitTime"]:
            raise ValueError("refusing to replace a newer report")
        # Keep the previous no-input sample as a separately selectable baseline
        # only for byte-identical builds of this same compiler revision.
        if (sha == report["go2wasm"] and report.get("runtimeConfig", {}).get("protocol") == "spx-input-replay-v1"
                and previous.get("hosts") == report["hosts"]
                and [(g["id"], g.get("wasmSHA256")) for g in previous["games"]] ==
                    [(g["id"], g.get("wasmSHA256")) for g in report["games"]]):
            idle = "idle" if previous.get("idleConfig") else "runtime"
            config = previous.get(idle + "Config", {})
            if config.get("windowMs") == 3000 and not config.get("protocol"):
                report["idleConfig"] = config
                for g, old in zip(report["games"], previous["games"]):
                    g["idle"] = old[idle]
                payload = json.dumps(report, indent=2, allow_nan=False)
        if sha != report["go2wasm"]:
            destination = history / (sha + ".json")
            if destination.exists() and json.loads(destination.read_text()) != previous:
                raise ValueError("conflicting history for " + sha)
            destination.write_bytes(latest.read_bytes())
    temp = latest.with_suffix(".tmp")
    temp.write_text(payload + "\n")
    temp.replace(latest)


def recover_blank_frame(batch, repeat):
    """Accept one independent repeat only for a previously blank canvas."""
    metadata = {k: v for k, v in batch.items() if k not in ("games", "measuredAt")}
    if metadata != {k: v for k, v in repeat.items() if k not in ("games", "measuredAt")}:
        raise ValueError("retry must use the same player and settings")
    if len(repeat["games"]) != 1:
        raise ValueError("expected a single-project retry")
    trial = repeat["games"][0].copy()
    original = next((r for r in batch["games"] if r["id"] == trial["id"]), None)
    if (not original or original["status"] != "blank_canvas" or "retry" in original
            or trial.get("guestSHA256") != original.get("guestSHA256")):
        raise ValueError("retry requires an unchanged guest and a blank first sample")
    if trial["status"] == "ok":
        trial["retry"] = {"firstStatus": "blank_canvas", "measuredAt": repeat["measuredAt"]}
        batch["games"][batch["games"].index(original)] = trial


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ("compile", "ixgo", "go2wasm", "web", "build", "browser-compile"):
        parser.add_argument("--" + option, type=Path, required=True)
    parser.add_argument("--publish", type=Path, help="write games.json here and archive the previous commit")
    parser.add_argument("--retry", type=Path, action="append", default=[],
                        help="single-project browser report repeating a blank canvas")
    args = parser.parse_args()
    try:
        reports = [json.loads(p.read_text(encoding="utf-8")) for p in (args.compile, args.ixgo, args.go2wasm)]
        for path in args.retry:
            repeat = json.loads(path.read_text())
            recover_blank_frame(reports[1 if "ixgo" in repeat else 2], repeat)
        result = merge(*reports, args.web, args.build, json.loads(args.browser_compile.read_text()))
        payload = json.dumps(result, indent=2, allow_nan=False)
        if args.publish:
            publish(args.publish, result, payload)
        else:
            print(payload)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
