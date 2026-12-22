"""Recheck changed binaries of already published games. Never produce FPS data."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile


METER = Path(__file__).resolve().parents[1] / "games/browser/measure.cjs"


def matches(report, game, measurements):
    replay = game["replay"]
    ticks = list(range(replay["firstTick"], replay["frames"] - 1))
    reference = None
    for backend in ("ixgo", "go2wasm"):
        data = measurements[backend]
        row, = data["games"]
        if (data["protocol"] != "spx-fixed-correctness-v1" or row["id"] != game["id"]
                or row["input"]["sha256"] != replay["sha256"]
                or row["input"]["fixedTimestep"] != 1 / 60
                or data["engineSHA256"] != report["runtimeConfig"]["engine"]["sha256"]
                or data["ispxSHA256"] != report["hosts"][backend]["sha256"]
                or (backend == "go2wasm" and row.get("guestSHA256") != game["wasmSHA256"])):
            raise ValueError("wrong game, replay or binary in correctness check")
        if row["status"] != "ok":
            print(game["id"], backend, row["status"])
            return False
        fixed = row["fixed"]
        if fixed["clock"] != backend or fixed["updates"] != replay["frames"]:
            raise ValueError("fixed logic clock did not cover the replay")
        audio = fixed["audio"]
        if (any(type(audio[k]) is not int or audio[k] < 0 for k in ("started", "ended", "active"))
                or audio["started"] != audio["ended"] + audio["active"]):
            raise ValueError("invalid fixed audio timeline")
        if reference is not None and audio != reference["audio"]:
            print(game["id"], "audio playback counts differ")
            return False
        for field in ("frames", "states"):
            series = fixed[field]
            if ([item[0] for item in series] != ticks or
                    any(not re.fullmatch("[a-f0-9]{64}", item[1]) for item in series)):
                raise ValueError("incomplete " + field + " in correctness check")
            if reference is not None and series != reference[field]:
                print(game["id"], field, "differ at tick", next(
                    a[0] for a, b in zip(series, reference[field]) if a != b))
                return False
        if not any(row[2] for row in fixed["frames"]):
            return False
        reference = fixed
    print(game["id"], len(ticks), "identical frames and states")
    return True


def check(work, report, game):
    """Use the verified build payload and the same XBP as the Pages player."""
    build = work / "payload/build"
    stock = work / "payload/web"
    results = {}
    with tempfile.TemporaryDirectory(dir=work) as folder:
        host = Path(folder) / "web"
        shutil.copytree(stock, host)
        for name in ("ispx.wasm", "native.js", "javascript.js"):
            shutil.copyfile(build / name, host / name)
        for backend, web in (("ixgo", stock), ("go2wasm", host)):
            out = Path(folder) / (backend + ".json")
            cmd = ["node", METER, web, work / "xbp", out, game["id"], "--auto", "--hz", "60", "--fixed-check"]
            if backend == "go2wasm":
                cmd.extend(["--native", "--guest-dir", build])
            subprocess.run(cmd, check=True, env=dict(os.environ, SPX_MANIFEST=str(work / "manifest.csv")))
            results[backend] = json.loads(out.read_text())
    return matches(report, game, results)
