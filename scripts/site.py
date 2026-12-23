"""Generate static JSON endpoints and the benchmark site for GitHub Pages."""
import argparse
import csv
import hashlib
import json
import math
import re
from pathlib import Path
import shutil

from replay import history_entry
from browser_builds import HEAP_FIELDS, check_heap, check_material_pixels, public_games, validate_builds

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "public"
API = SITE / "api"
BACKENDS = {"ixgo": "ixgoStatus", "go2wasm": "wasmStatus"}
PERCENTILES = {"p90Fps", "intervalCount", "frameTimeP90Ms"}


def write(filename, obj):
    (API / filename).write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n")


def positive_int(value):
    return type(value) is int and value > 0


def positive_number(value):
    return type(value) in (int, float) and math.isfinite(value) and value > 0


def measurements(records):
    if not isinstance(records, dict) or records.keys() - BACKENDS.keys():
        raise ValueError("invalid benchmark backend")
    for backend, data in records.items():
        if (not isinstance(data, dict) or not isinstance(data.get("status"), str)
                or not data["status"].strip()):
            raise ValueError(f"missing {backend} benchmark status")
        yield backend, data


def check_runtime(game, replay=False):
    source = game.get("replay")
    if source is not None:
        if (not replay or source.get("kind") not in ("recording", "sand-water", "scripted", "adapted")
                or (source["kind"] == "sand-water" and game["id"] != "30746682")
                or not re.fullmatch("[a-f0-9]{64}", source.get("sha256", ""))
                or not positive_int(source.get("frames"))
                or type(source.get("firstTick")) is not int
                or not 0 <= source["firstTick"] < source["frames"] - 2
                or not positive_number(source.get("fixedTimestep"))):
            raise ValueError("invalid input replay metadata")
    if replay and set(game.get("runtime", {})) != set(BACKENDS):
        raise ValueError("missing replay result")

    for backend, data in measurements(game.get("runtime", {})):
        label = f"{game['id']} {backend}"
        if replay and (source is None) != (data["status"] == "no_replay"):
            raise ValueError(f"{label}: inconsistent replay status")
        frames, elapsed = data.get("frames"), data.get("elapsedMs")
        if data["status"] != "ok":
            if ("fps" in data or PERCENTILES.intersection(data)
                    or ("frames" in data and not positive_int(frames))
                    or ("elapsedMs" in data and not positive_number(elapsed))):
                raise ValueError(f"{label}: invalid measurements for failed run")
            continue
        if game.get(BACKENDS[backend]) != "ok":
            raise ValueError(f"{label}: successful run requires a successful game build")
        if "materialPixels" in data:
            if not source or source["kind"] != "sand-water":
                raise ValueError(f"{label}: unexpected material coverage")
            check_material_pixels(data["materialPixels"])
        fps = data.get("fps")
        if (data.get("maxFPS") != 90 or not positive_int(data.get("updates"))
                or ("guestUpdates" in data and not positive_int(data["guestUpdates"]))
                # One draw can belong to the last update before the sampling window.
                or not positive_int(frames) or frames > data["updates"] + 1
                or not positive_number(elapsed) or not positive_number(fps)
                or not math.isclose(fps, 1000 * frames / elapsed, rel_tol=0, abs_tol=0.05)):
            raise ValueError(f"{label}: invalid frame rate")
        if replay and (data.get("firstDraw") != source["firstTick"]
                       or data.get("lastTick") != source["frames"] - 2
                       or not PERCENTILES.issubset(data)):
            raise ValueError(f"{label}: incomplete replay")
        # FPS and frame duration are ranked separately, so their P90s are not reciprocals.
        if PERCENTILES.intersection(data) and (
                not positive_int(data.get("intervalCount")) or data["intervalCount"] != frames - (0 if replay else 1)
                or not positive_number(data.get("p90Fps"))
                or not positive_number(data.get("frameTimeP90Ms"))):
            raise ValueError(f"{label}: invalid frame percentiles")


def check_gameplay(game, hz, *, repeated=False):
    source = game["replay"]
    if not source or (hz and source["fixedTimestep"] != 1 / hz):
        raise ValueError(f"{game['id']}: unexpected replay timestep")
    span = source["frames"] - 2 - source["firstTick"]
    runs = [r for r in game["runtime"].values() if r["status"] == "ok"]
    has_costs = any("updateMsSamples" in r for r in runs)
    for engine, item in game["runtime"].items():
        label = f"{game['id']} {engine} {hz} Hz"
        if repeated and item["status"] == "ok":
            samples = item.get("fpsSamples")
            if (not isinstance(samples, list) or len(samples) != 3
                    or not all(map(positive_number, samples)) or item["fps"] != sorted(samples)[1]):
                raise ValueError(f"{label}: expected median FPS from three replays")
            if has_costs:
                costs = item.get("updateMsSamples")
                center = sorted(range(3), key=samples.__getitem__)[1]
                if (not isinstance(costs, list) or len(costs) != 3
                        or not all(map(positive_number, costs)) or item["updates"] != span
                        or not math.isclose(costs[center] * span, item["updateMeanMs"] * item["frames"])):
                    raise ValueError(f"{label}: inconsistent per-update times")
            if engine == "go2wasm":
                check_heap(label, item)
            elif HEAP_FIELDS.intersection(item):
                raise ValueError(f"{label}: unexpected heap data for ixgo")
        elif "fpsSamples" in item or "updateMsSamples" in item or HEAP_FIELDS.intersection(item):
            raise ValueError(f"{label}: unexpected trial or heap data")
        if item["status"] != "ok":
            if {"logicHz", "simulationSpeed", "activityHz"}.intersection(item):
                raise ValueError(f"{game['id']}: failed run carries rates")
            continue
        if (item["updates" if hz else "frames"] != span or item["frames"] > span
                or item.get("buffer") != [480, 360]
                or not isinstance(item.get("renderer"), str) or not item["renderer"]
                or not positive_number(item.get("updateMeanMs"))
                or not positive_number(item.get("updateP90Ms"))
                or item["updateMeanMs"]*item["frames"] > item["elapsedMs"] + .01
                or type(item.get("overBudget")) is not int
                or not 0 <= item["overBudget"] <= item["frames"]):
            raise ValueError(f"{game['id']}: invalid SPX frame diagnostics")
        if not hz:  # Archived gameplay-v1 reports only timed draws.
            continue
        elapsed = item.get("logicElapsedMs")
        if (not positive_number(elapsed) or not positive_number(item.get("logicHz"))
                or not positive_number(item.get("simulationSpeed"))
                # Older reports counted nested dispatch callbacks.
                or ("guestUpdates" in item and not item["frames"] <= item["guestUpdates"] <= span * 2)
                or not math.isclose(item["logicHz"], 1000 * span / elapsed)
                or not math.isclose(item["simulationSpeed"], item["logicHz"] / hz)):
            raise ValueError(f"{game['id']}: invalid logic speed")
        if game["id"] in {"257", "30746682"}:
            n, rate = item.get("activityCount"), item.get("activityHz")
            if (type(n) is not int or n < 0 or type(rate) not in (int, float)
                    or (game["id"] == "257" and n > span)
                    or not math.isclose(rate, 1000 * n / elapsed)):
                raise ValueError(f"{game['id']}: invalid gameplay activity")


def check_runner(report):
    config = report.get("runtimeConfig", {})
    repeated = "repetitions" in config
    workload = config.get("workload")
    if workload == "gameplay-v3" and (not repeated or "measuredAt30" in config):
        raise ValueError("expected only repeated 60 Hz replays")
    if repeated and (workload not in ("gameplay-v2", "gameplay-v3")
                     or type(config["repetitions"]) is not int or config["repetitions"] != 3):
        raise ValueError("expected three trials for each SPX replay rate")
    builds = report.get("browserCompile", {})
    idle = report.get("idleConfig", {})
    if (config.get("runner") != "github-actions" or config.get("platform") != "linux"
            or report.get("platform") != "linux/amd64"
            or config.get("protocol") != "spx-input-replay-v1"
            or config.get("headless") is not True or not config.get("chrome")
            or builds.get("browser") != "Chrome " + config["chrome"]
            or builds.get("headless") is not True or builds.get("harnessPlatform") != "linux/x64"
            or not all(positive_int(config.get(k)) and config[k] < 2**53 for k in ("runId", "attempt"))
            or (report.get("spx"), report.get("ixgo")) != ("v4.0.4", "v1.2.6")):
        raise ValueError("invalid SPX Runner or browser metadata")
    if workload in ("gameplay-v1", "gameplay-v2", "gameplay-v3"):
        if idle:
            raise ValueError("unexpected idle configuration for gameplay")
        for g in report["games"]:
            if not g.get("replay") or "idle" in g:
                raise ValueError(f"{g['id']}: expected a gameplay input")
            if workload == "gameplay-v3" and ("replay30" in g or "runtime30" in g):
                raise ValueError(f"{g['id']}: unexpected 30 Hz data")
            check_gameplay(g, None if workload == "gameplay-v1" else 60, repeated=repeated)
            if workload == "gameplay-v2":
                baseline = dict(g, replay=g.get("replay30"), runtime=g.get("runtime30", {}))
                check_runtime(baseline, replay=True)
                check_gameplay(baseline, 30, repeated=repeated)
                fast, slow = g["replay"], baseline["replay"]
                if (fast["kind"] != slow["kind"] or fast["frames"] - 2 != 2*(slow["frames"] - 2)
                        or fast["firstTick"] != 2*slow["firstTick"]
                        or fast.get("confirmTick", 0) != 2*slow.get("confirmTick", 0)):
                    raise ValueError(f"{g['id']}: mismatched 30 and 60 Hz replays")
    elif (idle.get("warmupMs") != 1000 or idle.get("windowMs") != 3000 or idle.get("protocol")
            or any(idle.get(k) != config[k] for k in ("runner", "platform", "runId", "attempt",
                                                     "chrome", "headless", "maxFPS", "targetFPS"))):
        raise ValueError("inconsistent SPX Runner idle configuration")
    if (set(report.get("hosts", {})) != set(BACKENDS)
            or any(h["status"] != "ok" or not re.fullmatch("[a-f0-9]{64}", h.get("sha256", ""))
                   for h in report["hosts"].values())):
        raise ValueError("expected both measured SPX hosts")
    for game, build in zip(report["games"], builds["games"]):
        if (any(game.get(k) != "ok" for k in ("xgoStatus", "ixgoStatus", "wasmStatus"))
                or not positive_int(game.get("goBytes"))
                or not all(re.fullmatch("[a-f0-9]{64}", game.get(k, "")) for k in ("goSHA256", "wasmSHA256"))
                or "ixgoMs" not in build or "wasmMs" not in build):
            raise ValueError(f"{game['id']}: incomplete SPX Runner builds")
        if game.get("replay"):
            if "idle" in game:
                raise ValueError(f"{game['id']}: expected a replay only")
        else:
            idle_rows = game.get("idle", {})
            if (set(idle_rows) != set(BACKENDS)
                    or any(row["status"] == "no_replay" or
                           (row["status"] == "ok" and not PERCENTILES.issubset(row))
                           for row in idle_rows.values())):
                raise ValueError(f"{game['id']}: missing SPX idle measurements")


def validate_games(report, expected_sha=None, *, runner=False):
    sha = report.get("go2wasm")
    if (not isinstance(sha, str) or not re.fullmatch("[0-9a-f]{40}", sha)
            or (expected_sha is not None and expected_sha != sha)
            or not positive_int(report["runs"]) or report["runs"] > 100):
        raise ValueError("invalid game benchmark metadata")
    if expected_sha is not None or "compilerCommitTime" in report:
        seconds = report.get("compilerCommitTime")
        if not positive_int(seconds) or seconds >= 10**10:
            raise ValueError("expected compilerCommitTime in Unix seconds")
    if any(game.get("runtime") for game in report["games"]):
        config = report.get("runtimeConfig", {})
        if config.get("maxFPS") != 90 or config.get("targetFPS") != 60:
            raise ValueError("expected maxFPS 90 and targetFPS 60")
    for backend, host in measurements(report.get("hosts", {})):
        if "fps" in host or PERCENTILES.intersection(host):
            raise ValueError("frame rates belong to individual game runs")
        if host["status"] == "ok":
            if not positive_int(host.get("bytes")):
                raise ValueError(f"invalid {backend} host size")
        elif "bytes" in host or not isinstance(host.get("reason"), str) or not host["reason"].strip():
            raise ValueError(f"invalid {backend} host failure")
    rows = report["games"]
    with (ROOT / "corpus/manifest.csv").open() as f:
        inputs = list(csv.DictReader(f))
    ids = [g["id"] for g in rows]
    allowed = [entry["id"] for entry in inputs if entry["suite"] == "favorite"]
    # A pinned selection is part of the original build artifact. Historical
    # reports without it must still cover the entire corpus in manifest order.
    expected = allowed
    if runner and "ciGames" in report.get("provenance", {}):
        selected = report["provenance"]["ciGames"]
        if (report["provenance"].get("architecture") != "original-spx-host-guest-v1"
                or not isinstance(selected, list) or not selected
                or selected != [key for key in allowed if key in selected]):
            raise ValueError("invalid reviewed CI games")
        expected = selected
    if (not ids or len(set(ids)) != len(ids) or len(allowed) != len(inputs)
            or ((expected_sha is None or runner) and ids != expected)):
        raise ValueError("incomplete game report")
    for g in rows:
        if g["id"] not in allowed or g["suite"] != "favorite":
            raise ValueError("game does not match the Favorite games manifest")
        for pair in (g, g.get("expressions", {})):
            if (pair.get("wasmStatus") == "ok") != ("wasmBytes" in pair) or (
                    "wasmBytes" in pair and not positive_int(pair["wasmBytes"])):
                raise ValueError("wrong Wasm size or status")
        check_runtime(g, report.get("runtimeConfig", {}).get("protocol") == "spx-input-replay-v1")
        if "idle" in g:
            if report.get("idleConfig", {}).get("windowMs") != 3000:
                raise ValueError("invalid idle baseline")
            baseline = dict(g, runtime=g["idle"])
            baseline.pop("replay", None)
            check_runtime(baseline)
    validate_builds(report)
    if runner:
        check_runner(report)


def check_games(archive=None, *, runner=False):
    report = json.loads((archive or ROOT / "data/games.json").read_text())
    validate_games(report, archive.stem if archive else None, runner=runner)
    return report


def game_history():
    latest = check_games()
    reports = []
    for path in sorted((ROOT / "data/games-history").glob("*.json")):
        report = check_games(path)
        committed = report["compilerCommitTime"]
        if committed > latest.get("compilerCommitTime", 0):
            raise ValueError("games.json must contain the latest compiler commit")
        if report["go2wasm"] == latest["go2wasm"]:
            if committed != latest["compilerCommitTime"]:
                raise ValueError("inconsistent compilerCommitTime for the same commit")
            continue
        reports.append(report)
    # Legacy reports without commit times are readable only as a single snapshot.
    reports.append(latest)
    times = {r["go2wasm"]: r.get("compilerCommitTime") for r in reports}
    for path in sorted((ROOT / "data/runner-games").glob("*.json")):
        report = check_games(path, runner=True)
        if times.get(path.stem) not in (None, report["compilerCommitTime"]):
            raise ValueError("inconsistent compilerCommitTime across platforms")
        reports.append(report)
    return sorted(reports, key=lambda r: (r.get("compilerCommitTime", 0),
                                          r.get("runtimeConfig", {}).get("runId", 0)))


def case_lists(folder, summary):
    """Keep case details in the latest report only, outside the commit series."""
    cases = {key: [] for key in ("run", "compile", "examples")}
    # Go 1.26.0 js/wasm example functions, including examples without output.
    with (ROOT / "data/go1.26.0-examples.csv").open(encoding="utf-8", newline="") as refs:
        examples = {r["name"]: r["source"] for r in csv.DictReader(refs)}
    for name in ("testdir.csv", "examples.csv"):
        with (folder / name).open(encoding="utf-8", newline="") as stream:
            for row in csv.DictReader(stream):
                key = row.get("recipe", "examples")
                label = row["package"] + "." + row["example"] if key == "examples" else row["file"]
                item = dict(name=label, result=row["result"])
                if key == "examples":
                    item["source"] = "src/" + row["package"] + "/" + examples[label]
                else:
                    item["source"] = "test/" + label
                if row["wasm_bytes"]:
                    item["bytes"] = int(row["wasm_bytes"])
                if row.get("run_ns"):
                    item["runMs"] = int(row["run_ns"]) / 1_000_000
                cases[key].append(item)
    for key, rows in cases.items():
        total = summary[key]
        passed = sum(r["result"] == "PASS" for r in rows)
        eligible = sum(r["result"] not in ("BUILD", "NO_OUTPUT", "NO_PLAY") for r in rows)
        if (len(rows), eligible, passed) != (total["total"], total["eligible"], total["passed"]):
            raise ValueError("case list and summary differ for " + key)
    return dict(sha=summary["sha"], **cases)


def copy_site(source, dest):
    shutil.copytree(source, dest, dirs_exist_ok=True)
    # Pages caches static assets independently of each HTML document.
    digest = hashlib.sha256()
    for asset in sorted(source.iterdir()):
        if asset.suffix in (".css", ".js"):
            digest.update(asset.name.encode())
            digest.update(asset.read_bytes())
    version = digest.hexdigest()[:12]
    for page in ("index.html", "games.html"):
        html = (source / page).read_text()
        for asset in ("bench.js", "bench.css"):
            html = html.replace(f'"{asset}"', f'"{asset}?v={version}"')
        (dest / page).write_text(html)


def main(published=False):
    games = [public_games(g) for g in game_history()]
    copy_site(ROOT / "site", SITE)
    API.mkdir(parents=True, exist_ok=True)
    history = []
    for path in (ROOT / "reports").iterdir():
        if not re.fullmatch("[0-9a-f]{40}", path.name):
            continue
        result = history_entry(path)
        result["source"] = json.loads((path / "run.json").read_text())
        history.append(result)
    history.sort(key=lambda r: r["source"].get("committedAt", r["source"]["date"]), reverse=True)
    # Local snapshots remain available, even if the same SHA ran on Actions.
    current = next((g for g in reversed(games) if g.get("runtimeConfig", {}).get("runner") == "github-actions"),
                   games[-1])
    if published:
        # A Go-only archive may arrive while its SPX measurements are still running.
        first = next(i for i, row in enumerate(history) if row["sha"] == current["go2wasm"])
        history = history[first:]
    latest = history[0]
    folder = ROOT / "reports" / latest["sha"]
    write("cases.json", case_lists(folder, latest))
    for name in ["testdir.csv", "examples.csv"]:
        shutil.copyfile(folder / name, API / name)
    if "examplesExtra" in latest:
        shutil.copyfile(folder / "examples-extra.csv", API / "examples-extra.csv")
    else:
        (API / "examples-extra.csv").unlink(missing_ok=True)
    if "stdlib" in latest:
        source = folder / "audit" if "replayId" in latest["stdlib"] else folder
        shutil.copyfile(source / "stdlib.csv", API / "stdlib.csv")
    else:
        (API / "stdlib.csv").unlink(missing_ok=True)
    # A manual control experiment stays separate from automatic per-commit
    # samples. Associate it with the exact compiler, input and Wasm builds.
    controls = ROOT / "data/sand-water.json"
    if controls.exists():
        profile = json.loads(controls.read_text())
        source = next(r for r in games if r["go2wasm"] == profile["go2wasm"]
                      and r.get("runtimeConfig", {}).get("runner") == "github-actions")
        row = next(g for g in source["games"] if g["id"] == profile["id"])
        expected = {(n, mode, engine) for n in range(1, 4)
                    for mode in ("replay", "pointer") for engine in BACKENDS}
        rounds = profile["samples"]
        if (profile.get("buffer") != [480, 360] or len(rounds) != len(expected)
                or {(v["round"], v["mode"], v["player"]) for v in rounds} != expected
                or any(not positive_number(v["updateMeanMs"]) or not positive_number(v["elapsedMs"])
                       or not positive_int(v["frames"]) or not positive_number(v["fps"])
                       or not math.isclose(v["fps"], 1000 * v["frames"] / v["elapsedMs"])
                       for v in rounds)):
            raise ValueError("incomplete SPX controls")
        for sample in rounds:
            check_material_pixels(sample.get("materialPixels"))
        if (profile["guestSHA256"] != row["wasmSHA256"]
                or profile["hostSHA256"] != source["hosts"]["go2wasm"]["sha256"]
                or profile["inputSHA256"] != row["replay"]["sha256"]
                or profile["engineSHA256"] != source["runtimeConfig"]["engine"]["sha256"]):
            raise ValueError("SPX controls do not match the archived player")
        write("sand-water.json", profile)
    write("games.json", current)
    write("games-history.json", {"history": games})
    write("packages.json", latest["packages"]["items"])
    write("latest.json", latest)
    write("history.json", history)
    run = latest["run"]
    passed, total = run["passed"], run["eligible"]
    write("benchmark.json", dict(schemaVersion=1, label="benchmark", message=f"{passed}/{total}",
                                 color="18835e" if passed == total else "c55a28"))
    size = run["medianBytes"] / 1024
    write("wasm.json", dict(schemaVersion=1, label="wasm", message=f"{size:.1f} KiB median",
                            color="5343cc", namedLogo="webassembly"))
    print(latest["sha"], passed, total, size)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--collect-spx", action="store_true", help="archive verified main-branch SPX reports")
    parser.add_argument("--published", action="store_true", help="render the archived Go/SPX pair")
    args = parser.parse_args()
    if args.collect_spx:
        import spx_collect
        spx_collect.collect(ROOT, validate_games)
    main(args.published)
