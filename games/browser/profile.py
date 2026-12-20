"""Verify a single Runner's control experiment and keep the three rounds."""
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from report import ORIGINAL, runtime


def read(folder, name):
    return json.loads((folder / (name + ".json")).read_text())


def summarize(folder, run):
    build = read(folder, "build")
    game, = build["games"]
    if game["id"] != "30746682" or game["wasmStatus"] != "ok" or build["platform"] != "linux/amd64":
        raise ValueError("expected the sand and water project on Linux")
    out = dict(id=game["id"], go2wasm=build["go2wasm"], runId=run, buffer=[480, 360], samples=[])
    for n in (1, 2, 3):
        for mode in ("replay", "pointer"):
            for name in ("ixgo", "go2wasm"):
                raw = read(folder, f"{n}-{mode}-{name}")
                row, = raw["games"]
                if (raw["platform"] != "linux" or not raw["headless"]
                        or row["status"] != "ok" or row["id"] != game["id"]
                        or row["buffer"] != [480, 360] or raw["viewport"] != {"width": 480, "height": 360}
                        or raw.get("diagnostic", "replay") != mode
                        or (raw["ispxSHA256"] == ORIGINAL) != (name == "ixgo")):
                    raise ValueError(f"invalid control {n}/{mode}/{name}")
                fixed = mode != "pointer"
                expected = "spx-input-replay-v1" if fixed else "wall-clock-pointer-v1"
                if fixed != ("input" in row) or raw["protocol"] != expected:
                    raise ValueError("invalid control timebase")
                checks = dict(chrome=raw["chrome"], engineSHA256=raw["engineSHA256"],
                              renderer=row["renderer"], inputSHA256=row["input"]["sha256"] if fixed else row["pathSHA256"])
                if fixed:
                    checks["replay"] = row["input"]
                if name == "go2wasm":
                    checks.update(guestSHA256=row["guestSHA256"], hostSHA256=raw["ispxSHA256"])
                for key, value in checks.items():
                    if out.setdefault(key, value) != value:
                        raise ValueError("inconsistent " + key)
                result = runtime(row, "ok", name == "go2wasm")
                pixels = row["materialPixels"]
                if (set(pixels) != {"sand", "water"} or sum(pixels.values()) > 376 * 218
                        or any(type(npx) is not int or npx <= 100 for npx in pixels.values())):
                    raise ValueError("invalid sand or water coverage")
                out["samples"].append(dict(mode=mode, player=name, round=n, materialPixels=pixels, **{
                    k: result[k] for k in ("frames", "elapsedMs", "fps", "updateMeanMs", "frameTimeP90Ms")
                }))
    return out


if __name__ == "__main__":
    print(json.dumps(summarize(Path(sys.argv[1]), int(sys.argv[2])), indent=2))
