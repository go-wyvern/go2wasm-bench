"""Generate static JSON endpoints and the benchmark site for GitHub Pages."""
import csv
from bisect import bisect_right
import json
import re
from pathlib import Path
import shutil

from replay import history_entry

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "public"
API = SITE / "api"


def write(filename, obj):
    (API / filename).write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n")


def check_games():
    report = json.loads((ROOT / "data/games.json").read_text())
    if not re.fullmatch("[0-9a-f]{40}", report["go2wasm"]) or not 1 <= report["runs"] <= 100:
        raise ValueError("invalid game benchmark metadata")
    rows = report["games"]
    with (ROOT / "corpus/manifest.csv").open() as f:
        inputs = list(csv.DictReader(f))
    if len(rows) != 100 or len(set(g["id"] for g in rows)) != len(rows):
        raise ValueError("incomplete game report")
    if sorted(g["suite"] for g in rows) != ["extra"] * 46 + ["favorite"] * 54:
        raise ValueError("unexpected game groups")
    for g, entry in zip(rows, inputs, strict=True):
        if (g["id"], g["suite"]) != (entry["id"], entry["suite"]):
            raise ValueError("game IDs do not match manifest")
        for pair in (g, g.get("expressions", {})):
            if (pair.get("wasmStatus") == "ok") != bool(pair.get("wasmBytes")):
                raise ValueError("wrong Wasm size or status")


def main():
    check_games()
    shutil.copytree(ROOT / "site", SITE, dirs_exist_ok=True)
    API.mkdir(parents=True, exist_ok=True)
    history = []
    for path in (ROOT / "reports").iterdir():
        if not re.fullmatch("[0-9a-f]{40}", path.name):
            continue
        result = history_entry(path)
        result["source"] = json.loads((path / "run.json").read_text())
        bins = [0]*7
        with (path / "testdir.csv").open(newline="") as csv_file:
            for row in csv.DictReader(csv_file):
                if row["recipe"] == "run" and row["result"] == "PASS":
                    bins[bisect_right([1,16,64,128,256,512], int(row["wasm_bytes"])/1024)] += 1
        result["runBins"] = bins
        history.append(result)
    history.sort(key=lambda r: r["source"].get("committedAt", r["source"]["date"]), reverse=True)
    latest = history[0]
    folder = ROOT / "reports" / latest["sha"]
    for name in ["testdir.csv", "examples.csv"]:
        shutil.copyfile(folder / name, API / name)
    if "stdlib" in latest:
        source = folder / "audit" if "replayId" in latest["stdlib"] else folder
        shutil.copyfile(source / "stdlib.csv", API / "stdlib.csv")
    else:
        (API / "stdlib.csv").unlink(missing_ok=True)
    shutil.copyfile(ROOT / "data/games.json", API / "games.json")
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
    main()
