#!/usr/bin/env python3
"""Package authorized Favorite scripts and split Pages assets from prebuilt guests."""

import argparse
import csv
import hashlib
import json
from pathlib import Path
import re
import zipfile

from prepare import MANIFEST
from serve import local_file
from session import patch_runtime, patch_runner


def favorites():
    with MANIFEST.open(encoding="utf-8", newline="") as f:
        keys = [r["id"] for r in csv.DictReader(f) if r["suite"] == "favorite"]
    if not keys or len(set(keys)) != len(keys) or not all(re.fullmatch("[0-9]+", k) for k in keys):
        raise ValueError("expected unique numeric Favorite IDs")
    return sorted(keys, key=int)


def validate(scripts):
    if not isinstance(scripts, dict) or "main.spx" not in scripts:
        raise ValueError("missing main.spx")
    # Sprite identifiers can contain non-ASCII letters.
    for name, text in scripts.items():
        if not re.fullmatch(r"\w+\.spx", name) or not isinstance(text, str):
            raise ValueError(f"invalid script: {name!r}")


def pack(source, archive):
    keys = favorites()
    with zipfile.ZipFile(archive, "x") as output:
        for key in keys:
            with zipfile.ZipFile(local_file(source.resolve(), key + ".xbp")) as project:
                # ZipFile.read(name) picks the last duplicate, as in the desktop benchmark.
                scripts = {name: project.read(name).decode("utf-8")
                           for name in dict.fromkeys(project.namelist())
                           if not name.startswith("assets/") and name.endswith(".spx")}
            validate(scripts)
            payload = json.dumps(scripts, ensure_ascii=False, sort_keys=True).encode("utf-8")
            output.writestr(zipfile.ZipInfo(key + ".json"), payload, zipfile.ZIP_DEFLATED)
    print(f"{len(keys)} games, {archive.stat().st_size} bytes")
    print(hashlib.sha256(archive.read_bytes()).hexdigest(), " " + archive.name)


def split_game(bundle):
    # The release bundle has already passed static.py --install-player checks.
    # Keep one asset archive shared by both modes. Only prebuilt mode fetches the guest.
    assets = bundle.with_suffix(".tmp")
    with zipfile.ZipFile(bundle) as src, zipfile.ZipFile(
        assets, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=3
    ) as dst:
        guest = src.read("game.wasm")
        for entry in src.infolist():
            if entry.filename.startswith("assets/"):
                dst.writestr(entry.filename, src.read(entry))
    bundle.with_suffix(".wasm").write_bytes(guest)
    assets.replace(bundle)


def install(archive, player):
    keys = favorites()
    games = player / "games"
    lab = player / "lab/index.js"
    js = lab.read_text(encoding="utf-8")
    old = "return fflate.unzipSync(new Uint8Array(zipped))"
    if js.count(old) != 1:
        raise ValueError("expected SPX 4.0.4 lab archive loader")
    with zipfile.ZipFile(archive) as z:
        if sorted(z.namelist()) != sorted(k + ".json" for k in keys):
            raise ValueError("script set differs from the Favorite manifest")
        # The checksummed scripts archive covers the full corpus. Install
        # only the bundles verified by static.py for this deployment.
        catalog = json.loads((player / "catalog.json").read_text(encoding="utf-8"))
        selected = [game["id"] for game in catalog["games"]]
        if (not selected or len(set(selected)) != len(selected) or not set(selected) <= set(keys)
                or set(selected) != {path.stem for path in games.glob("*.zip")}):
            raise ValueError("bundles differ from the selected games")
        keys = selected
        for key in keys:
            payload = z.read(key + ".json")
            validate(json.loads(payload))
            (games / (key + ".json")).write_bytes(payload)
    for key in keys:
        split_game(games / (key + ".zip"))
    js = js.replace(old, """const files = fflate.unzipSync(new Uint8Array(zipped))
    const guest = await fetch('games/' + favoriteID + '.wasm')
    if (!guest.ok) throw new Error('Game module HTTP ' + guest.status)
    files['game.wasm'] = new Uint8Array(await guest.arrayBuffer())
    return files""")
    lab.write_text(js, encoding="utf-8")
    catalog_path = player / "catalog.json"
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    # Response streams expose decoded bytes, even when Pages compresses
    # the HTTP response. Record final sizes after separating the bundles.
    catalog["runtime"] = {}
    for name in ("engine.zip", "engine.wasm", "ispx.wasm"):
        path = player / name
        with path.open("rb") as f:
            digest = hashlib.file_digest(f, "sha256").hexdigest()
        catalog["runtime"][name] = dict(bytes=path.stat().st_size, sha256=digest)
    catalog["hostBytes"] = catalog["runtime"]["ispx.wasm"]["bytes"]
    catalog["engineBytes"] = sum(catalog["runtime"][k]["bytes"]
                                 for k in ("engine.zip", "engine.wasm", "ispx.wasm"))
    for row in catalog["games"]:
        row["assetBytes"] = (games / (row["id"] + ".zip")).stat().st_size
        row["scriptBytes"] = (games / (row["id"] + ".json")).stat().st_size

    # SPX 4.0.4 fetches its binaries internally. Let the player observe
    # these streams without replacing window.fetch or downloading twice.
    runner = player / "game.js"
    code = runner.read_text(encoding="utf-8")
    for call in ("fetch(this.wasmURL('ispx.wasm'))", "fetch(this.assetURLs[this.packName])",
                 "await fetch(url)"):
        if code.count(call) != 1:
            raise ValueError("expected SPX 4.0.4 runtime downloads")
        code = code.replace(call, call.replace("fetch(", "(this.config.fetchAsset || fetch)("))
    runner.write_text(patch_runtime(code), encoding="utf-8")
    html = player / "runner.html"
    html.write_text(patch_runner(html.read_text(encoding="utf-8")), encoding="utf-8")
    # Both playback modes use the Host from the measured build artifact.
    catalog["liveCommit"] = catalog["commit"]
    catalog_path.write_text(json.dumps(catalog, allow_nan=False) + "\n", encoding="utf-8")
    print(f"Installed {len(keys)} Favorite games with separate scripts, assets and modules")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(required=True)
    create = commands.add_parser("pack", help="extract approved SPX scripts from Favorite XBPs")
    create.add_argument("xbp", type=Path)
    create.add_argument("archive", type=Path)
    publish = commands.add_parser("install", help="split published games after static.py --install-player")
    publish.add_argument("archive", type=Path)
    publish.add_argument("player", type=Path)
    args = parser.parse_args()
    if hasattr(args, "xbp"):
        pack(args.xbp, args.archive)
    else:
        install(args.archive, args.player)
