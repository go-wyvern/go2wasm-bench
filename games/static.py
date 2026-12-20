#!/usr/bin/env python3
"""Build plain static files for an authorized subset of Favorite demos."""
import argparse
import csv
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import zipfile

from prepare import INDEX, MANIFEST, configure
from serve import WEB_FILES, local_file

SUFFIXES = {".json", ".png", ".svg", ".ttf", ".otf", ".wav", ".mp3"}


def bundle(path, package, module):
    with zipfile.ZipFile(package) as src, zipfile.ZipFile(
        path, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=3
    ) as out:
        src.getinfo(INDEX)
        # Preserve the final entry, as the release loader does for duplicate names.
        for name in dict.fromkeys(src.namelist()):
            if not name.startswith("assets/") or name.endswith("/"):
                continue
            file = PurePosixPath(name)
            if (".." in file.parts or "\\" in name or str(file) != name
                    or file.suffix.lower() not in SUFFIXES):
                raise ValueError(f"Unexpected asset path: {name}")
            data = src.read(name)
            out.writestr(name, configure(data) if name == INDEX else data)
        out.write(module, "game.wasm")


def build_static(web, xbp, build, output, ids):
    with MANIFEST.open(encoding="utf-8", newline="") as f:
        available = {r["id"] for r in csv.DictReader(f) if r["suite"] == "favorite"}
    if not ids or len(ids) != len(set(ids)) or not all(
        key in available and re.fullmatch("[0-9]+", key) for key in ids
    ):
        raise ValueError("Select unique Favorite IDs")
    if not (web / "index.html").is_file():
        web = web / "web"
    web, xbp, build = web.resolve(), xbp.resolve(), build.resolve()
    output.mkdir(parents=True, exist_ok=False)
    (output / "lab").mkdir()
    for name in WEB_FILES - {"game.zip", "lab/index.js"}:
        src = local_file(build if name == "ispx.wasm" else web, name)
        shutil.copyfile(src, output / name)
    player = output / "game.js"
    old = """path.endsWith('.json')"""
    js = player.read_text()
    if js.count(old) != 1:
        raise ValueError("Expected SPX 4.0.4 game.js")
    player.write_text(js.replace(old, old + ' || path === "game.wasm"'))
    shutil.copyfile(Path(__file__).parent / "adapter" / "LICENSE.spx", output / "LICENSE.spx")
    (output / "NOTICE.txt").write_text(
        "SPX Web runtime 4.0.4, https://github.com/goplus/spx (Apache-2.0).\n"
        "Adapted lab/index.js for a project subpath and game selection, game.js to forward game.wasm, "
        "ispx.wasm for go2wasm Host and Guest. Games and their assets belong to their creators.\n"
        + "".join(f"https://scratch.mit.edu/projects/{key}/\n" for key in ids)
    )
    # Pass explicit relative URLs to the unmodified runner. GitHub Pages
    # serves project sites beneath a path prefix instead of at the root.
    js = local_file(web, "lab/index.js").read_text(encoding="utf-8")
    for original, replacement in [
        ("primary: '/game.zip'", "primary: 'games/' + favoriteID + '.zip'"),
        ("runnerWindow.initEngine(null,", """runnerWindow.initEngine({
        "engine.zip": "engine.zip",
        "engine.wasm": "engine.wasm",
        "ispx.wasm": "ispx.wasm",
        "game.zip": LAB_CONFIG.projects.primary
    },"""),
    ]:
        if js.count(original) != 1:
            raise ValueError("Expected SPX 4.0.4 lab/index.js")
        js = js.replace(original, replacement)
    prelude = """const favoriteIDs = %s
const favoriteID = new URLSearchParams(location.search).get("game") || favoriteIDs[0]
if (!favoriteIDs.includes(favoriteID)) {
    document.body.textContent = "Unknown Favorite game"
    throw new Error("Unknown Favorite game")
}
document.title = "SPX · " + favoriteID + " · go2wasm"
const projectLink = document.createElement("a")
projectLink.href = "https://scratch.mit.edu/projects/" + favoriteID + "/"
projectLink.textContent = "Favorite #" + favoriteID + " ↗"
const historyLink = document.createElement("a")
historyLink.href = "../games.html?game=" + favoriteID + "#game-history"
historyLink.textContent = "Benchmarks ↗"
const nav = document.createElement("nav")
nav.style.cssText = "display:flex; flex-wrap:wrap; gap:18px; align-items:center; margin:4px 6px 16px"
nav.append("go2wasm  /  Host + Guest", projectLink, historyLink)
for (const link of [projectLink, historyLink]) link.style.color = "#8fdac8"
document.body.prepend(nav)
""" % json.dumps(ids)
    (output / "lab/index.js").write_text(prelude + js, encoding="utf-8")
    (output / "games").mkdir()
    for key in ids:
        bundle(output / "games" / (key + ".zip"), local_file(xbp, key + ".xbp"),
               local_file(build, key + ".wasm"))


def check_player(player):
    """Check the published set and reject source files or unknown payloads."""
    with MANIFEST.open(encoding="utf-8", newline="") as f:
        expected = {r["id"] for r in csv.DictReader(f) if r["suite"] == "favorite"}
    actual = {p.stem for p in (player / "games").glob("*.zip")}
    if expected != actual:
        raise ValueError("published set differs from the Favorite manifest")
    for game in sorted(actual):
        check_bundle(player / "games" / (game + ".zip"))
    print(f"Verified {len(actual)} Favorite bundles")


def check_bundle(game):
    with zipfile.ZipFile(game) as z:
        for name in z.namelist():
            if name == "game.wasm":
                continue
            path = PurePosixPath(name)
            if not name.startswith("assets/") or ".." in path.parts or path.suffix.lower() not in SUFFIXES:
                raise ValueError("unexpected entry: " + name)
        if json.loads(z.read(INDEX))["maxFPS"] != 90 or not z.read("game.wasm").startswith(b"\x00asm"):
            raise ValueError("invalid module or frame cap: " + game.name)


def release_files(player, destination):
    """Publish a fixed runtime and independently downloadable groups of games."""
    import hashlib
    destination.mkdir(parents=True, exist_ok=False)
    packages = []
    for game in sorted((player / "games").glob("*.zip")):
        check_bundle(game)
        packages.append(game)
    if not packages:
        raise ValueError("no Favorite games")
    files = sorted(player / name for name in WEB_FILES - {"game.zip"} | {"LICENSE.spx", "NOTICE.txt"})
    groups = [files, []]
    total = 0
    for game in packages:
        size = game.stat().st_size
        if total and total + size > 48 << 20:
            groups.append([])
            total = 0
        groups[-1].append(game)
        total += size
    for index, files in enumerate(groups):
        path = destination / f"favorite-{index:02}.zip"
        with zipfile.ZipFile(path, "x") as z:
            for file in files:
                z.write(file, file.relative_to(player), zipfile.ZIP_STORED if index else zipfile.ZIP_DEFLATED)
        print(hashlib.sha256(path.read_bytes()).hexdigest(), " " + path.name)


if __name__ == "__main__":
    import sys
    if len(sys.argv) == 3 and sys.argv[1] == "--check":
        check_player(Path(sys.argv[2]))
        sys.exit(0)
    p = argparse.ArgumentParser(description=__doc__)
    for name in ("web", "xbp", "build", "output"):
        p.add_argument(name, type=Path)
    p.add_argument("ids", nargs="+", help="Favorite IDs approved for redistribution")
    p.add_argument("--release", type=Path, help="group the files for GitHub Releases and print SHA256SUMS")
    args = p.parse_args()
    build_static(args.web, args.xbp, args.build, args.output, args.ids)
    if args.release:
        release_files(args.output, args.release)
