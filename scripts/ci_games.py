"""Resolve reviewed Favorites before restoring archives or compiling Guests."""
import argparse
import csv
import json
import math
from pathlib import Path
import re
from statistics import median

from publication import ROOT, REVIEWS, compilation_passed, identity as fingerprint, read, replay_verified


def previously_admitted(review, key, archive=ROOT / "data/runner-games"):
    """Keep an existing CI regression under observation, never expand the set."""
    sha = review.get("monitoringFrom")
    if not isinstance(sha, str) or not re.fullmatch("[0-9a-f]{40}", sha):
        return False
    report = read(archive / (sha + ".json"))
    return (report["go2wasm"] == sha and key in report["provenance"].get("ciGames", [])
            and any(g["id"] == key and fingerprint(report, g) == review["identity"]
                    for g in report["games"]))


def qualified(review, key):
    identity = review["identity"]
    if (identity["id"] != key or not all(re.fullmatch("[0-9a-f]{64}", identity[field])
            for field in ("host", "guest", "go", "engine", "ixgo", "replay"))):
        return False
    first, last = review["firstTick"], review["lastTick"]
    if not (0 <= first < last and replay_verified(review, first, last)):
        return False
    local = review["local"]

    def middle(values):
        if len(values) != 3 or not all(type(v) in (int, float) and math.isfinite(v) and v > 0 for v in values):
            raise ValueError(f"{key}: expected three positive local measurements")
        return median(values)

    samples = local["compileSamples"]
    fields = ("wasmMs", "ixgoMs", "wasmTotalMs", "ixgoTotalMs", "wasmPrepareMs", "ixgoPrepareMs")
    times = {k: middle([s.get(k) for s in samples]) for k in fields}
    for sample in samples:
        for engine in ("wasm", "ixgo"):
            total = sample[engine + "Ms"] + sample[engine + "PrepareMs"]
            if abs(total - sample[engine + "TotalMs"]) > 0.001001:
                return False
    timing_ok = compilation_passed(times)
    if "monitoringFrom" in review:
        # The previous policy required pure compilation below half of ixgo.
        timing_ok = previously_admitted(review, key) and 2 * times["wasmMs"] < times["ixgoMs"]
    return (local["maxFPS"] == 90 and 0 < local["guestBytes"] <= 5 * local["goBytes"]
            and timing_ok
            and middle(local["wasmFPS"]) >= max(55, middle(local["ixgoFPS"])))


def selection(part=None, published=None, *, reviews=REVIEWS, manifest=ROOT / "corpus/manifest.csv"):
    """One file per local review, ordered by the original corpus manifest."""
    with manifest.open(newline="") as f:
        corpus = [row for row in csv.DictReader(f) if row["suite"] == "favorite"]
    ids = {row["id"] for row in corpus}
    if len(ids) != len(corpus):
        raise ValueError("duplicate Favorite ID")
    selected = {}
    for path in sorted(reviews.glob("*.json")):
        key = path.stem
        entry = read(path)
        archive = entry["part"]
        if (key not in ids or not re.fullmatch("[0-9]+", key)
                or not re.fullmatch("[0-9]{2}", archive) or archive == "00"
                or not qualified(entry, key)):
            raise ValueError(f"invalid local Favorite review {path.name}")
        if published is not None and "monitoringFrom" in entry:
            continue
        if part is None or archive == part:
            selected[key] = archive
    if published is not None:
        wanted = [g["id"] for g in read(published)["games"]]
        if len(wanted) != len(set(wanted)) or not set(wanted) <= selected.keys():
            raise ValueError("published IDs outside reviewed Favorites")
        selected = {key: selected[key] for key in wanted}
    if not selected:
        raise ValueError("no locally verified Favorites selected")
    return [row for row in corpus if row["id"] in selected], sorted(set(selected.values()))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--part")
    group.add_argument("--published", type=Path)
    args = parser.parse_args()
    rows, parts = selection(args.part, args.published)
    with args.output.open("w", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=rows[0])
        writer.writeheader()
        writer.writerows(rows)
    print(json.dumps(parts, separators=(",", ":")))
