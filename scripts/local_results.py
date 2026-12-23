"""Validate local Chrome data against the corresponding archived build."""
import json
from pathlib import Path
import re
import runpy

from browser_builds import public_games

SITE = runpy.run_path(str(Path(__file__).with_name("site.py")))


def validate_local(report, reference):
    sha = reference["go2wasm"]
    SITE["validate_games"](report, sha)
    cfg = report["runtimeConfig"]
    browser = report["browserCompile"]
    if (cfg.get("runner") != "local-chrome" or cfg.get("workload") != "gameplay-v3"
            or cfg.get("protocol") != "spx-input-replay-v1" or cfg.get("repetitions") != 3
            or cfg.get("platform") not in ("linux", "darwin")
            or cfg.get("headless") is not True or browser.get("headless") is not True
            or cfg.get("viewport") != {"width": 480, "height": 360}
            or not browser["harnessPlatform"].startswith(cfg["platform"] + "/")
            or browser["browser"] != "Chrome " + cfg["chrome"]
            or browser["protocol"] != "paired-ispx-v1"
            or any(k in cfg for k in ("runId", "attempt", "artifactId", "measuredAt30"))):
        raise ValueError("expected a local three-round 60 Hz Chrome benchmark")
    for key in ("compilerCommitTime", "go", "spx", "ixgo", "provenance", "hosts"):
        if report[key] != reference[key]:
            raise ValueError(f"local {key} differs from the archived build")
    if cfg["engine"] != reference["runtimeConfig"]["engine"]:
        raise ValueError("local SPX engine differs from the archived build")
    source = reference["provenance"]
    if (source["compilerSHA"] != sha or source["architecture"] != "original-spx-host-guest-v1"
            or [g["id"] for g in report["games"]] != source["ciGames"]):
        raise ValueError("expected the complete original-SPX build")
    for game, original in zip(report["games"], reference["games"], strict=True):
        for key in ("id", "goSHA256", "goBytes", "wasmSHA256", "wasmBytes", "replay"):
            if game[key] != original[key]:
                raise ValueError(f"{game['id']}: different {key}")
        if (any(game[field] != "ok" for field in ("wasmStatus", "ixgoStatus", "xgoStatus"))
                or any(game["runtime"][engine]["status"] != "ok" for engine in ("ixgo", "go2wasm"))
                or any(k in game for k in ("runtime30", "replay30", "idle"))):
            raise ValueError(f"{game['id']}: incomplete local benchmark")
        SITE["check_gameplay"](game, 60, repeated=True)


def history(data, ids):
    """Keep local measurements out of Runner history and the player catalog."""
    from publication import subset

    result = []
    for path in (data / "local-games").glob("*.json"):
        if not re.fullmatch("[a-f0-9]{40}", path.stem):
            raise ValueError(f"invalid local benchmark name {path.name}")
        report = json.loads(path.read_bytes())
        reference = json.loads((data / "runner-games" / path.name).read_bytes())
        if report["go2wasm"] != path.stem:
            raise ValueError("local report and filename differ")
        validate_local(report, reference)
        if ids and ids.issubset({g["id"] for g in report["games"]}):
            result.append(subset(public_games(report), ids))
    return sorted(result, key=lambda r: (r["compilerCommitTime"], r["go2wasm"]))
