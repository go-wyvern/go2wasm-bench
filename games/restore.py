#!/usr/bin/env python3
"""Restore the effective Favorite XBP inputs from the published release assets."""

import argparse
import csv
import hashlib
from io import BytesIO
import json
from pathlib import Path, PurePosixPath
import zipfile

from prepare import INDEX
from sources import favorites, validate
from static import SUFFIXES


def verified_files(folder, checksums, selected=None):
    for line in Path(__file__).with_name(checksums).read_text().splitlines():
        digest, name = line.split()
        if selected is not None and name not in selected:
            continue
        path = folder / name
        # Part zero contains the old player only. CI uses the stock SPX release.
        if name == "favorite-00.zip" and not path.exists():
            continue
        sha = hashlib.sha256()
        with path.open("rb") as f:
            for block in iter(lambda: f.read(1 << 20), b""):
                sha.update(block)
        if sha.hexdigest() != digest:
            raise ValueError(f"checksum mismatch for {name}")
        if name != "favorite-00.zip":
            yield path


def project(bundle, scripts, output):
    validate(scripts)
    with zipfile.ZipFile(bundle) as assets, zipfile.ZipFile(output, "x") as xbp:
        if json.loads(assets.read(INDEX))["maxFPS"] != 90:
            raise ValueError(f"unexpected frame cap for {output.name}")
        # The release packager already selected the last value at each duplicate
        # path, matching the SPX loader. Never reuse the old compiled guest.
        for name in assets.namelist():
            if name == "game.wasm":
                continue
            path = PurePosixPath(name)
            if (not name.startswith("assets/") or ".." in path.parts or "\\" in name
                    or str(path) != name or path.suffix.lower() not in SUFFIXES):
                raise ValueError(f"unexpected asset path: {name}")
            xbp.writestr(zipfile.ZipInfo(name), assets.read(name), zipfile.ZIP_DEFLATED, compresslevel=1)
        for name, source in scripts.items():
            xbp.writestr(zipfile.ZipInfo(name), source.encode("utf-8"), zipfile.ZIP_DEFLATED)


def restore(folder, output, parts=None, manifest=None):
    keys = favorites()
    wanted = None
    if manifest is not None:
        with manifest.open(newline="") as f:
            ids = [row["id"] for row in csv.DictReader(f)]
        wanted = set(ids)
        if not wanted or len(wanted) != len(ids) or not wanted <= set(keys):
            raise ValueError("invalid Favorite selection")
    pending = {f"games/{key}.zip": key for key in keys}
    scripts_path, = verified_files(folder, "scripts.sha256")
    selected = None
    if parts is not None:
        selected = {f"favorite-{part}.zip" for part in parts}
        if not selected or len(selected) != len(parts):
            raise ValueError("expected unique part numbers")
    archives = list(verified_files(folder, "favorite.sha256", selected))
    if selected is not None and {p.name for p in archives} != selected:
        raise ValueError("unknown Favorite part number")
    with zipfile.ZipFile(scripts_path) as scripts:
        if sorted(scripts.namelist()) != sorted(k + ".json" for k in keys):
            raise ValueError("script set differs from the Favorite manifest")
        output.mkdir(parents=True, exist_ok=False)
        for part in archives:
            with zipfile.ZipFile(part) as games:
                for name in games.namelist():
                    key = pending.pop(name, None)
                    if not key:
                        raise ValueError(f"unexpected or duplicate release entry: {name}")
                    if wanted is not None and key not in wanted:
                        continue
                    project(BytesIO(games.read(name)), json.loads(scripts.read(key + ".json")),
                            output / (key + ".xbp"))
    if wanted is not None:
        missing = wanted.intersection(pending.values())
        if missing:
            raise ValueError(f"missing selected games: {sorted(missing)}")
    elif pending and selected is None:
        raise ValueError(f"missing games: {sorted(pending)}")
    count = len(wanted) if wanted is not None else len(keys) - len(pending)
    if not count:
        raise ValueError("selection contains no Favorite games")
    print(f"Restored {count} Favorite projects without precompiled guests")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release_assets_dir", type=Path)
    parser.add_argument("xbp_dir", type=Path)
    parser.add_argument("--parts", nargs="+", metavar="NN",
                        help="restore only these release archives, e.g. --parts 01 02")
    parser.add_argument("--manifest", type=Path, help="restore only the selected Favorite projects")
    args = parser.parse_args()
    restore(args.release_assets_dir, args.xbp_dir, args.parts, args.manifest)
