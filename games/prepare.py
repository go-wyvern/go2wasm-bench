#!/usr/bin/env python3
"""Copy Favorite XBP archives into a fresh local directory with maxFPS set to 90."""

import argparse
import copy
import csv
import json
from pathlib import Path
import re
import warnings
import zipfile


MANIFEST = Path(__file__).resolve().parents[1] / "corpus" / "manifest.csv"
INDEX = "assets/index.json"


def configure(data):
    # Keep formatting, key order and number spellings outside this value intact.
    expected = json.loads(data)
    expected["maxFPS"] = 90
    output, count = re.subn(rb'("maxFPS"\s*:\s*)\d+(?=\s*[,}])', rb'\g<1>90', data)
    if count != 1 or json.loads(output) != expected:
        raise ValueError(f"expected a single integer maxFPS in {INDEX}")
    return output


def prepare(source, destination):
    with zipfile.ZipFile(source) as src, zipfile.ZipFile(destination, "x") as dst:
        src.getinfo(INDEX)  # Require a project index before writing entries.
        dst.comment = src.comment
        with warnings.catch_warnings():
            # Some Scratch projects contain multiple entries with the same name.
            # Preserve their order and contents, including all earlier versions.
            warnings.filterwarnings("ignore", message="Duplicate name:", category=UserWarning)
            for entry in src.infolist():
                data = src.read(entry)
                if entry.filename == INDEX:
                    data = configure(data)
                dst.writestr(copy.copy(entry), data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="directory containing <id>.xbp")
    parser.add_argument("output", type=Path, help="new directory for the 90 FPS copies")
    args = parser.parse_args()
    with MANIFEST.open(encoding="utf-8", newline="") as stream:
        ids = [row["id"] for row in csv.DictReader(stream) if row["suite"] == "favorite"]
    if not ids or len(set(ids)) != len(ids) or not all(re.fullmatch("[0-9]+", key) for key in ids):
        raise ValueError("expected unique numeric Favorite IDs")
    args.output.mkdir(parents=True, exist_ok=False)
    for key in ids:
        name = f"{key}.xbp"
        prepare(args.source / name, args.output / name)
    print(f"Prepared {len(ids)} Favorite projects with maxFPS=90")


if __name__ == "__main__":
    main()
