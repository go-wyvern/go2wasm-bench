"""Select public Favorite games after validating and archiving the CI selection."""
import argparse
from decimal import Decimal
import hashlib
import json
import math
from pathlib import Path
import re
import shutil
from statistics import median


ROOT = Path(__file__).resolve().parents[1]
REVIEWS = ROOT / "data/game-reviews"


def load(path):
    return path.read_text(encoding="utf-8")


def read(path):
    return json.loads(load(path))


def write(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, allow_nan=False) + "\n", encoding="utf-8")


def published_games(reviews):
    """Only successful Pages deployments can add IDs to this ledger."""
    path = reviews.parent / "published-games.json"
    runs = read(path) if path.exists() else {}
    if not isinstance(runs, dict) or not all(re.fullmatch("[0-9]+", key) and type(run) is int
                                             and run > 0 for key, run in runs.items()):
        raise ValueError("invalid Pages deployment record")
    return set(runs)


def valid_run(run):
    fps = run.get("fps")
    return run.get("status") == "ok" and type(fps) in (int, float) and math.isfinite(fps) and fps > 0


def playable(report, game):
    cfg = report["runtimeConfig"]
    replay = game.get("replay")
    return (bool(replay) and replay.get("fixedTimestep") == 1 / 60
            and cfg["maxFPS"] == 90 and cfg["targetFPS"] == 60
            and all(game.get(k, "ok") == "ok" for k in ("xgoStatus", "ixgoStatus", "wasmStatus"))
            and all(valid_run(game["runtime"][key]) for key in ("go2wasm", "ixgo")))


def within_time_margin(value, baseline):
    return 10 * Decimal(str(value)) <= 11 * Decimal(str(baseline))


def compilation_passed(build, *, cloud=False):
    """Judge pure compilation only. Keep setup as an editor startup diagnostic."""
    pure, baseline = build["wasmMs"], build["ixgoMs"]
    return within_time_margin(pure, baseline) if cloud else pure < baseline


def fps_passed(fps, reference, *, cloud=False):
    if fps < 55:
        return False
    if fps > 58:
        return True
    if cloud:
        return 10 * Decimal(str(fps)) >= 9 * Decimal(str(reference))
    return fps >= reference


def measured(report, game, build, *, cloud=False):
    """Strict targets by default. Only Pages may allow relative CI timing noise."""
    cfg = report["runtimeConfig"]
    w, i = (game["runtime"][key] for key in ("go2wasm", "ixgo"))
    allow_noise = cloud and cfg.get("runner") == "github-actions" and cfg.get("repetitions") == 3
    timing = compilation_passed(build, cloud=allow_noise)
    fps = playable(report, game) and fps_passed(w["fps"], i["fps"], cloud=allow_noise)
    return {
        "compile": timing,
        "size": 0 < game["wasmBytes"] <= 5 * game["goBytes"],
        "fps": bool(fps),
    }


def identity(report, game):
    # Reuse a local review only while the tested inputs, binaries and engine match.
    return dict(id=game["id"], go=game["goSHA256"], guest=game["wasmSHA256"],
                host=report["hosts"]["go2wasm"]["sha256"], ixgo=report["hosts"]["ixgo"]["sha256"],
                engine=report["runtimeConfig"]["engine"]["sha256"], replay=game["replay"]["sha256"])


def verification_keys(report):
    """Bind replay and live-build checks to their inputs, independent of site and timing changes."""
    cfg, source = report["runtimeConfig"], report["provenance"]
    harness = (
        "scripts/check_replay.py", "games/favorite.sha256", "games/scripts.sha256",
        "games/browser/measure.cjs", "games/browser/replay.cjs", "games/browser/inputs.json",
        "games/browser/fixed-replay.js", "games/session.py", "games/sources.py",
        "games/webcompiler/verify.cjs", "games/player/compiler.worker.js",
        "games/player/loader.js", "games/player/session.js", "games/player/original-host.js",
    )
    shared = {path: hashlib.sha256((ROOT / path).read_bytes()).hexdigest() for path in harness}
    shared.update(viewport=cfg["viewport"], architecture=source["architecture"],
                  spx=source["spxSHA"], ixgoSpx=source["ixgoSpxSHA"], files=source["artifactFiles"])
    keys = {}
    for game in report["games"]:
        if not playable(report, game):
            continue
        inputs = [shared, identity(report, game), game["replay"]]
        keys[game["id"]] = hashlib.sha256(json.dumps(inputs, sort_keys=True).encode()).hexdigest()
    return keys


def verified_games(report, reviews):
    """Reuse only successful deployments. Eligibility and current runtime errors still apply."""
    path = reviews.parent / "verified-player.json"
    if not path.exists():
        return set()
    record = read(path)
    if (not re.fullmatch("[a-f0-9]{40}", record["compiler"])
            or type(record["run"]) is not int or record["run"] <= 0):
        raise ValueError("invalid player verification record")
    return {key for key, digest in verification_keys(report).items()
            if record["games"].get(key) == digest} & published_games(reviews)


def reviewed(report, game, evidence, *, published=False, recheck=None):
    """Local evidence is a reviewed record, never inferred from real-time FPS."""
    if "monitoringFrom" in evidence:
        return False
    first, last = game["replay"]["firstTick"], game["replay"]["frames"] - 2
    from ci_games import qualified
    if not replay_verified(evidence, first, last) or not qualified(evidence, game["id"], published=published):
        return False
    current = identity(report, game)
    previous = evidence["identity"]
    if previous != current:
        # An old review cannot certify new binaries. Only a previously deployed
        # game with the same replay can get a fresh paired check on Pages.
        return (published and previous["replay"] == current["replay"]
                and recheck is not None and recheck(report, game))
    local = evidence.get("local", {})
    return local.get("guestBytes") == game["wasmBytes"] and local.get("goBytes") == game["goBytes"]


def replay_verified(evidence, first, last):
    return replay_recorded(evidence, first, last) and not evidence.get("replayMismatch")


def replay_recorded(evidence, first, last):
    """A complete observation may document a mismatch for CI diagnostics."""
    count = last - first + 1
    matched = [evidence.get(k) for k in ("matchingFrames", "matchingStates")]
    if not all(type(n) is int and 0 <= n <= count for n in matched):
        return False
    if evidence.get("replayMismatch") is True:
        if not (evidence.get("observedFrames") == evidence.get("observedStates") == count
                and min(matched) < count):
            return False
    elif min(matched) != count or evidence.get("replayMismatch"):
        return False
    fields = evidence.get("stateFields")
    return (evidence.get("fixedHz") == 60 and evidence.get("sameSeed") is True
            and evidence.get("firstTick") == first and evidence.get("lastTick") == last
            and isinstance(fields, list) and bool(fields)
            and all(isinstance(x, str) and x.strip() for x in fields)
            and evidence.get("realTimeInputOK") is True
            and evidence.get("noRuntimeErrors") is True)


def select(report, reviews, *, recheck=None):
    if (report["browserCompile"]["protocol"] != "paired-ispx-v1"
            or report["runtimeConfig"]["workload"] != "gameplay-v3"
            or report["provenance"]["architecture"] != "original-spx-host-guest-v1"):
        raise ValueError("expected the paired original SPX report")
    builds = {r["id"]: r for r in report["browserCompile"]["games"]}
    ids = set()
    passed = 0
    tolerated = {}
    below = {}
    pending = []
    previous = published_games(reviews)
    for game in report["games"]:
        key = game["id"]
        build = builds[key]
        strict = measured(report, game, build)
        passed += int(all(strict.values()))
        path = reviews / (key + ".json")
        if not playable(report, game) or not path.exists():
            continue
        evidence = read(path)
        if evidence.get("replayMismatch"):
            # Public diagnostics contain CI data only, without links to playable files.
            runs = game["runtime"]
            pending.append(dict(id=key, wasmFPS=runs["go2wasm"]["fps"], ixgoFPS=runs["ixgo"]["fps"]))
            continue
        if not reviewed(report, game, evidence, published=key in previous, recheck=recheck):
            continue
        if not all(strict.values()):
            limits = measured(report, game, build, cloud=True)
            if key not in previous and not (limits["compile"] and limits["size"]):
                continue
            within = all(limits.values())
            reasons = []
            if build["wasmMs"] >= build["ixgoMs"]:
                reasons.append("compile")
            if not strict["size"]:
                reasons.append("size")
            if not strict["fps"]:
                reasons.append("fps")
            if within:
                tolerated[key] = reasons
            else:
                below[key] = reasons
        ids.add(key)
    counts = dict(total=len(report["games"]), measured=passed, published=len(ids),
                  withinTolerance=tolerated, belowTarget=below)
    if pending:
        counts["replayPending"] = pending
    return ids, counts


def subset(report, ids):
    def keep(rows):
        return [row for row in rows if row["id"] in ids]
    build = report["browserCompile"]
    return dict(report, games=keep(report["games"]), browserCompile=dict(build, games=keep(build["games"])))


def plan(report, reviews):
    """Resolve downloads before staging. Pending games have no publication approval yet."""
    pending = []
    verified = verified_games(report, reviews)

    def enqueue(_, game):
        if game["id"] in verified:
            return True
        pending.append(game["id"])
        return False
    ids, _ = select(report, reviews, recheck=enqueue)
    return dict(games=[dict(id=k) for k in sorted(ids.union(pending))], pending=pending)


def local_chrome(reviews, ids):
    """Publish per-game medians separately from single-commit Runner reports."""
    from local_results import history
    games = []
    data = reviews.parent
    # File sizes can be recovered by content digest, even when the local
    # measurements predate the first complete local benchmark archive.
    sizes = {}
    for path in (data / "runner-games").glob("*.json"):
        for host in read(path).get("hosts", {}).values():
            if host.get("status") == "ok":
                sizes[host["sha256"]] = host["bytes"]
    for key in sorted(ids, key=int):
        review = read(reviews / (key + ".json"))
        local = review.get("local", {})
        version = local.get("compiler") or local.get("compilerTree")
        fps_version = local.get("fpsCompiler") or version
        if not all(re.fullmatch("[a-f0-9]{40}", v or "") for v in (version, fps_version)):
            continue
        if not (local.get("chrome") and local.get("platform") and local.get("maxFPS") == 90):
            continue
        samples = local.get("compileSamples", [])
        series = {name: [sample.get(name) for sample in samples]
                  for name in ("xgoMs", "wasmPrepareMs", "ixgoPrepareMs", "wasmMs", "ixgoMs")}
        series.update(wasmFps=local.get("wasmFPS"), ixgoFps=local.get("ixgoFPS"))
        if not all(isinstance(a, list) and len(a) == 3 and
                   all(type(x) in (int, float) and math.isfinite(x) and x > 0 for x in a)
                   for a in series.values()):
            continue
        go, guest = local.get("goBytes"), local.get("guestBytes")
        if not all(type(x) is int and x > 0 for x in (go, guest)):
            continue
        row = {k: median(a) for k, a in series.items()}
        for engine, field in (("ixgo", "ixgo"), ("go2wasm", "host")):
            size = sizes.get(review["identity"].get(field))
            if size:
                row[engine + "HostBytes"] = size
        games.append(dict(row, id=key, version=version, tree=not local.get("compiler"),
                          fpsVersion=fps_version, chrome=local["chrome"], platform=local["platform"],
                          goBytes=go, wasmBytes=guest))
    hosts = {}
    for engine in ("ixgo", "go2wasm"):
        field = engine + "HostBytes"
        if games and all(field in row for row in games):
            values = [row[field] for row in games]
            hosts[engine] = (dict(status="ok", bytes=values[0]) if min(values) == max(values)
                             else dict(range=[min(values), max(values)]))
    return dict(games=games, hosts=hosts, history=history(data, ids))


def stage(site, reviews, work=None):
    api = site / "api"
    report = read(api / "games.json")
    if report["go2wasm"] != read(api / "latest.json")["sha"]:
        raise ValueError("compiler and SPX reports differ")
    verified = verified_games(report, reviews)

    def recheck(report, game):
        if game["id"] in verified:
            return True
        if work is None:
            return False
        from check_replay import check
        return check(work, report, game)

    ids, counts = select(report, reviews, recheck=recheck)
    current = dict(subset(report, ids), publication=counts)
    # Retain trends for admitted games. Never splice legacy worker times into
    # the first-launch series or silently change the population of a trend.
    history = []
    for old in read(api / "games-history.json")["history"]:
        if (ids and old["go2wasm"] != report["go2wasm"]
                and old.get("browserCompile", {}).get("protocol") == "paired-ispx-v1"
                and old.get("runtimeConfig", {}).get("runner") == "github-actions"
                and ids.issubset({g["id"] for g in old["games"]})):
            history.append(subset(old, ids))
    write(api / "games.json", current)
    write(api / "local-chrome.json", local_chrome(reviews, ids))
    write(api / "games-history.json", {"history": history + [current]})
    # The archived 30 Hz control is not a measurement of the public cohort.
    (api / "sand-water.json").unlink(missing_ok=True)
    names = site / "game-names.js"
    prefix = "export const gameNames = "
    labels = json.loads(load(names).split(prefix, 1)[1])
    names.write_text(prefix + json.dumps({k: v for k, v in labels.items() if k in ids},
                                        ensure_ascii=False) + "\n", encoding="utf-8")
    if not ids:
        play = site / "play"
        play.mkdir(exist_ok=True)
        if set(play.iterdir()) - {play / "index.html", play / "catalog.json"}:
            raise ValueError("expected a clean Pages output directory")
        # Use the same status page in the standalone player and the docs iframe.
        html = load(site / "games.html").replace("<head>", '<head>\n  <base href="../">', 1)
        (play / "index.html").write_text(html, encoding="utf-8")
        write(play / "catalog.json", dict(commit=report["go2wasm"], games=[], publication=counts,
                                          benchSHA=report["provenance"]["benchSHA"],
                                          spxSHA=report["provenance"]["spxSHA"],
                                          runId=report["runtimeConfig"]["runId"]))
    print(f"Pages: {counts['published']}/{counts['total']} games, {counts['measured']} meet measured targets")


def install(site, src):
    """Only copy the approved modules, assets and source files into the Pages tree."""
    report = read(site / "api/games.json")
    selected = {row["id"]: row for row in report["games"]}
    catalog = read(src / "catalog.json")
    if (not selected or catalog["commit"] != report["go2wasm"]
            or catalog["runId"] != report["runtimeConfig"]["runId"]
            or catalog["runtime"]["ispx.wasm"] != report["provenance"]["host"]):
        raise ValueError("player and publication differ")
    games = [g for g in catalog["games"] if g["id"] in selected]
    if {g["id"] for g in games} != set(selected):
        raise ValueError("missing qualified games")
    dest = site / "play"
    shutil.copytree(src, dest, ignore=shutil.ignore_patterns("games", "catalog.json", "ispx-lite.wasm"))
    (dest / "games").mkdir()
    for g in games:
        key = g["id"]
        if (not re.fullmatch(r"[0-9]+", key) or g.get("compilerSHA") != catalog["commit"]
                or g["wasmSHA256"] != selected[key]["wasmSHA256"]
                or hashlib.sha256((src / "games" / (key + ".wasm")).read_bytes()).hexdigest() != g["wasmSHA256"]):
            raise ValueError(f"unverified player guest {key}")
        for ext in (".zip", ".json", ".wasm"):
            shutil.copyfile(src / "games" / (key + ext), dest / "games" / (key + ext))
    lab = dest / "lab/index.js"
    code, replacements = re.subn(r"^const favoriteIDs = \[.*?\]", "const favoriteIDs = " +
                                 json.dumps([g["id"] for g in games]), load(lab), flags=re.M)
    if replacements != 1:
        raise ValueError("unknown lab game list")
    lab.write_text(code, encoding="utf-8")
    write(dest / "catalog.json", dict(catalog, games=games, publication=report["publication"]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("plan").add_argument("output", type=Path)
    actions.add_parser("stage").add_argument("--work", type=Path)
    actions.add_parser("checks", help="emit changed verification records for the staged player")
    actions.add_parser("install").add_argument("source", type=Path)
    check = actions.add_parser("check", help="check a local review against an archived compiler run")
    check.add_argument("compiler")
    check.add_argument("game")
    args = parser.parse_args()
    if args.action == "plan":
        write(args.output, plan(read(ROOT / "public/api/games.json"), REVIEWS))
    elif args.action == "stage":
        stage(ROOT / "public", REVIEWS, args.work)
    elif args.action == "checks":
        report = read(ROOT / "public/api/games.json")
        if {g["id"] for g in report["games"]} - verified_games(report, REVIEWS):
            print(json.dumps(verification_keys(report), separators=(",", ":")))
    elif args.action == "install":
        install(ROOT / "public", args.source)
    else:
        if not re.fullmatch("[a-f0-9]{40}", args.compiler) or not args.game.isdigit():
            parser.error("expected full compiler SHA and numeric Favorite ID")
        r = read(ROOT / "data/runner-games" / (args.compiler + ".json"))
        g = next(x for x in r["games"] if x["id"] == args.game)
        t = next(x for x in r["browserCompile"]["games"] if x["id"] == args.game)
        ids, counts = select(r, REVIEWS)
        print(json.dumps(dict(identity=identity(r, g), targets=measured(r, g, t),
                              published=args.game in ids,
                              withinTolerance=counts["withinTolerance"].get(args.game, []),
                              belowTarget=counts["belowTarget"].get(args.game, []),
                              firstTick=g["replay"]["firstTick"], lastTick=g["replay"]["frames"] - 2), indent=2))
        if args.game not in ids:
            raise SystemExit("Not yet eligible for publication")


if __name__ == "__main__":
    main()
