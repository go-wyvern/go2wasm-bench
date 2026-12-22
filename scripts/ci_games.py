"""Resolve reviewed Favorites before restoring archives or compiling Guests."""
import argparse
import csv
import json
import math
from pathlib import Path
import re
from statistics import median

from publication import ROOT, REVIEWS, compilation_passed, fps_passed, identity as fingerprint, published_games, read, replay_recorded


def previously_admitted(review, key, archive=ROOT / "data/runner-games"):
    """Keep an existing CI regression under observation, never expand the set."""
    sha = review.get("monitoringFrom")
    if not isinstance(sha, str) or not re.fullmatch("[0-9a-f]{40}", sha):
        return False
    report = read(archive / (sha + ".json"))
    return (report["go2wasm"] == sha and key in report["provenance"].get("ciGames", [])
            and any(g["id"] == key and fingerprint(report, g) == review["identity"]
                    for g in report["games"]))


def qualified(review, key, *, published=False, for_ci=False):
    identity = review["identity"]
    if (identity["id"] != key or not all(re.fullmatch("[0-9a-f]{64}", identity[field])
            for field in ("host", "guest", "go", "engine", "ixgo", "replay"))):
        return False
    first, last = review["firstTick"], review["lastTick"]
    # A complete but diverging replay is useful in CI. Never certify it for play.
    mismatch = review.get("replayMismatch") is True
    if mismatch and (not for_ci or "monitoringFrom" in review):
        return False
    if not (0 <= first < last and replay_recorded(review, first, last)):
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
    fps, reference = middle(local["wasmFPS"]), middle(local["ixgoFPS"])
    # Games limited by the same frame budget can enter below 55 FPS.
    fps_ok = fps_passed(fps, reference) or fps >= reference
    if local["maxFPS"] != 90 or local["guestBytes"] <= 0 or local["goBytes"] <= 0:
        return False
    if published and "monitoringFrom" not in review:
        return True  # Renew correctness evidence even if performance regressed.
    return timing_ok and fps_ok and local["guestBytes"] <= 5 * local["goBytes"]


def selection(part=None, published=None, *, reviews=REVIEWS, manifest=ROOT / "corpus/manifest.csv"):
    """One file per local review, ordered by the original corpus manifest."""
    with manifest.open(newline="") as f:
        corpus = [row for row in csv.DictReader(f) if row["suite"] == "favorite"]
    ids = {row["id"] for row in corpus}
    if len(ids) != len(corpus):
        raise ValueError("duplicate Favorite ID")
    selected = {}
    previous = published_games(reviews)
    wanted = [g["id"] for g in read(published)["games"]] if published is not None else None
    for path in sorted(reviews.glob("*.json")):
        key = path.stem
        if wanted is not None and key not in wanted:
            continue  # A failed review must not block removal from the live player.
        entry = read(path)
        archive = entry["part"]
        if (key not in ids or not re.fullmatch("[0-9]+", key)
                or not re.fullmatch("[0-9]{2}", archive) or archive == "00"
                or not qualified(entry, key, published=key in previous, for_ci=wanted is None)):
            raise ValueError(f"invalid local Favorite review {path.name}")
        if published is not None and "monitoringFrom" in entry:
            continue
        if part is None or archive == part:
            selected[key] = archive
    if wanted is not None:
        if len(wanted) != len(selected) or set(wanted) != selected.keys():
            raise ValueError("published IDs outside reviewed Favorites")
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
