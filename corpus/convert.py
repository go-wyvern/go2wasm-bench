#!/usr/bin/env python3
"""Convert the pinned local Scratch corpus to XBP without running game code."""

import argparse
import csv
import hashlib
from pathlib import Path
import re
import subprocess
import tempfile
import zipfile

MANIFEST = Path(__file__).with_name("manifest.csv")


def sources(root, rows):
    checksums = set()
    ids = set()
    for row in rows:
        project, source = row["id"], row["source_id"]
        checksum = row["source_sha256"]
        if row["suite"] != "favorite":
            raise ValueError(f"{project}: expected the favorite suite")
        if not all(re.fullmatch(r"[0-9]+", v) for v in (project, source)):
            raise ValueError("Expected numeric project IDs")
        if project in ids or checksum in checksums:
            raise ValueError(f"Duplicate ID or archive for {project}")
        ids.add(project)
        checksums.add(checksum)
        files = (root / source).glob("*.sb[23]")
        for path in files:
            if path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == checksum:
                yield project, path
                break
        else:
            raise ValueError(f"{project}: missing or modified Scratch archive in folder {source}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sources", type=Path, help="directory with one folder per Scratch ID")
    parser.add_argument("output", type=Path, help="new local directory for the converted archives")
    parser.add_argument("--converter", default="sb2xbp", help="sb2xbp executable")
    args = parser.parse_args()
    with MANIFEST.open(encoding="utf-8", newline="") as stream:
        projects = list(sources(args.sources, csv.DictReader(stream)))
    args.output.mkdir(parents=True, exist_ok=False)
    for n, (project, source) in enumerate(projects, 1):
        print(f"[{n}/{len(projects)}] {project}", flush=True)
        with tempfile.TemporaryDirectory(dir=args.output) as folder:
            archive = Path(folder) / f"{project}.xbp"
            subprocess.run([args.converter, "-o", archive, source], check=True, timeout=180)
            with zipfile.ZipFile(archive) as game:
                if game.testzip() or not any(name.endswith(".spx") for name in game.namelist()):
                    raise ValueError(f"{project}: invalid XBP or missing scripts")
            archive.rename(args.output / archive.name)


if __name__ == "__main__":
    main()
