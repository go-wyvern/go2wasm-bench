"""Select public Favorite games after validating and archiving the CI selection."""
import argparse
from decimal import Decimal
import hashlib
import json
from pathlib import Path
import re
import shutil


ROOT = Path(__file__).resolve().parents[1]
REVIEWS = ROOT / "data/game-reviews"


def load(path):
    return path.read_text(encoding="utf-8")


def read(path):
    return json.loads(load(path))


def write(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, allow_nan=False) + "\n", encoding="utf-8")


def compilation_passed(build):
    """Use per-run totals, never the sum of two independently selected medians."""
    return (2 * build["wasmTotalMs"] < build["ixgoTotalMs"]
            and build["wasmMs"] < build["ixgoMs"])


def measured(report, game, build, *, cloud=False):
    """Strict targets by default. Only Pages may allow relative CI timing noise."""
    cfg = report["runtimeConfig"]
    w, i = (game["runtime"][key] for key in ("go2wasm", "ixgo"))
    replay = (game.get("replay") and w["status"] == i["status"] == "ok"
              and cfg["maxFPS"] == 90 and cfg["targetFPS"] == 60
              and game["replay"]["fixedTimestep"] == 1 / 60)
    timing = compilation_passed(build)
    fps = replay and w["fps"] >= max(55, i["fps"])
    if cloud and cfg.get("runner") == "github-actions" and cfg.get("repetitions") == 3:
        # Inclusive cutoffs on the reported decimals, before UI rounding.
        # 110% of the first-build target is 55% of the ixgo time.
        total, reference, pure, baseline = (Decimal(str(build[k])) for k in
            ("wasmTotalMs", "ixgoTotalMs", "wasmMs", "ixgoMs"))
        timing = 20 * total <= 11 * reference and 10 * pure <= 11 * baseline
        fps = (replay and w["fps"] >= 55
               and 10 * Decimal(str(w["fps"])) >= 9 * Decimal(str(i["fps"])))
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


def reviewed(report, game, evidence):
    """Local evidence is a reviewed record, never inferred from real-time FPS."""
    if "monitoringFrom" in evidence or evidence.get("identity") != identity(report, game):
        return False
    first, last = game["replay"]["firstTick"], game["replay"]["frames"] - 2
    # Recheck the strict three-run review even when republishing an existing
    # archive. Import here because the CI selector shares the strict rules above.
    from ci_games import qualified
    local = evidence.get("local", {})
    return (replay_verified(evidence, first, last)
            and local.get("guestBytes") == game["wasmBytes"]
            and local.get("goBytes") == game["goBytes"]
            and qualified(evidence, game["id"]))


def replay_verified(evidence, first, last):
    count = last - first + 1
    fields = evidence.get("stateFields")
    return (evidence.get("fixedHz") == 60 and evidence.get("sameSeed") is True
            and evidence.get("firstTick") == first and evidence.get("lastTick") == last
            and evidence.get("matchingFrames") == evidence.get("matchingStates") == count
            and isinstance(fields, list) and bool(fields)
            and all(isinstance(x, str) and x.strip() for x in fields)
            and evidence.get("realTimeInputOK") is True
            and evidence.get("noRuntimeErrors") is True)


def select(report, reviews):
    if (report["browserCompile"]["protocol"] != "paired-ispx-v1"
            or report["runtimeConfig"]["workload"] != "gameplay-v3"
            or report["provenance"]["architecture"] != "original-spx-host-guest-v1"):
        raise ValueError("expected the paired original SPX report")
    builds = {r["id"]: r for r in report["browserCompile"]["games"]}
    ids = set()
    passed = 0
    tolerated = {}
    for game in report["games"]:
        key = game["id"]
        build = builds[key]
        strict = measured(report, game, build)
        passed += int(all(strict.values()))
        path = reviews / (key + ".json")
        if not path.exists() or not reviewed(report, game, read(path)):
            continue
        if not all(strict.values()):
            if not all(measured(report, game, build, cloud=True).values()):
                continue
            reasons = []
            if 2 * build["wasmTotalMs"] >= build["ixgoTotalMs"]:
                reasons.append("total")
            if build["wasmMs"] >= build["ixgoMs"]:
                reasons.append("compile")
            if not strict["fps"]:
                reasons.append("fps")
            tolerated[key] = reasons
        ids.add(key)
    return ids, dict(total=len(report["games"]), measured=passed, published=len(ids),
                     withinTolerance=tolerated)


def subset(report, ids):
    def keep(rows):
        return [row for row in rows if row["id"] in ids]
    build = report["browserCompile"]
    return dict(report, games=keep(report["games"]), browserCompile=dict(build, games=keep(build["games"])))


def stage(site, reviews):
    api = site / "api"
    report = read(api / "games.json")
    if report["go2wasm"] != read(api / "latest.json")["sha"]:
        raise ValueError("compiler and SPX reports differ")
    ids, counts = select(report, reviews)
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
    actions.add_parser("stage")
    actions.add_parser("install").add_argument("source", type=Path)
    check = actions.add_parser("check", help="check a local review against an archived compiler run")
    check.add_argument("compiler")
    check.add_argument("game")
    args = parser.parse_args()
    if args.action == "stage":
        stage(ROOT / "public", REVIEWS)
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
                              firstTick=g["replay"]["firstTick"], lastTick=g["replay"]["frames"] - 2), indent=2))
        if args.game not in ids:
            raise SystemExit("Not yet eligible for publication")


if __name__ == "__main__":
    main()
