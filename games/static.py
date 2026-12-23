#!/usr/bin/env python3
"""Build plain static files for an authorized subset of Favorite demos."""
import argparse
import csv
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import zipfile

from prepare import INDEX, MANIFEST, configure
from serve import WEB_FILES, local_file
from session import forward_guest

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
    player.write_text(forward_guest(player.read_text(encoding="utf-8")), encoding="utf-8")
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
    manifest = Path(os.environ.get("SPX_CI_MANIFEST", MANIFEST))
    with manifest.open(encoding="utf-8", newline="") as f:
        expected = {r["id"] for r in csv.DictReader(f) if r["suite"] == "favorite"}
    actual = {p.stem for p in (player / "games").glob("*.zip")}
    if expected != actual:
        raise ValueError("published set differs from the Favorite manifest")
    modules = {key: check_bundle(player / "games" / (key + ".zip"))
               for key in sorted(actual, key=int)}
    print(f"Verified {len(actual)} Favorite bundles")
    return modules


def check_bundle(game):
    with zipfile.ZipFile(game) as z:
        for name in z.namelist():
            if name == "game.wasm":
                continue
            path = PurePosixPath(name)
            if not name.startswith("assets/") or ".." in path.parts or path.suffix.lower() not in SUFFIXES:
                raise ValueError("unexpected entry: " + name)
        guest = z.read("game.wasm")
        if json.loads(z.read(INDEX))["maxFPS"] != 90 or not guest.startswith(b"\x00asm"):
            raise ValueError("invalid module or frame cap: " + game.name)
        return len(guest), hashlib.sha256(guest).hexdigest()


def player_catalog(player, commit, data):
    """Show browser measurements only for the exact released host and guest."""
    if not re.fullmatch("[0-9a-f]{40}", commit):
        raise ValueError("expected a full go2wasm commit ID")
    # SPX gameplay reports are authoritative for the native Host and Guests.
    # Fall back to the compiler report for historical pages that predate the
    # original-SPX Host/Guest workflow.
    path = data / "runner-games" / (commit + ".json")
    if not path.is_file():
        path = data / "games.json"
    report = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
    host = (player / "ispx.wasm").read_bytes()
    recorded = report.get("hosts", {}).get("go2wasm", {})
    bench = report.get("browserCompile") or {}
    trusted = (recorded.get("status") == "ok" and recorded.get("bytes") == len(host)
               and recorded.get("sha256") == hashlib.sha256(host).hexdigest()
               and bench.get("protocol") in ("paired-workers-v1", "paired-workers-v2", "paired-ispx-v1")
               and bench.get("go2wasm") == report.get("go2wasm") and bench.get("runs") == 3)
    if trusted and bench["protocol"] == "paired-ispx-v1":
        reference = player / "ixgo/ispx.wasm"
        trusted = (reference.is_file() and bench.get("compilerSHA256") == recorded["sha256"]
                   and bench.get("ixgoHostSHA256") == hashlib.sha256(reference.read_bytes()).hexdigest())
    timings = {g["id"]: g for g in bench["games"]} if trusted else {}
    games = []
    for key, (size, digest) in check_player(player).items():
        game = dict(id=key, wasmBytes=size, wasmSHA256=digest)
        row = timings.get(key, {})
        if row.get("wasmBytes") == size and row.get("wasmSHA256") == digest:
            game["compilerSHA"] = bench["go2wasm"]
            game["comparison"] = {k: row[k] for k in
                                  ("xgoMs", "ixgoTotalMs", "wasmTotalMs", "ixgoMs", "wasmMs",
                                   "ixgoPrepareMs", "wasmPrepareMs") if k in row}
        games.append(game)
    result = dict(commit=commit, hostBytes=len(host), games=games)
    if trusted:
        source = report.get("provenance", {})
        if source.get("spxSHA"):
            result.update(spxSHA=source["spxSHA"], benchSHA=source["benchSHA"])
            if source.get("ixgoSpxSHA"):
                result["ixgoSpxSHA"] = source["ixgoSpxSHA"]
            if report.get("runtimeConfig", {}).get("runId"):
                result["runId"] = report["runtimeConfig"]["runId"]
        result["benchmark"] = {k: bench[k] for k in ("go2wasm", "browser", "ixgo", "runs", "protocol")}
    return result


def install_player(player, commit, build=None):
    """Keep the release lab available while letting Pages update the UI independently."""
    here = Path(__file__).resolve().parent
    if build is not None:
        # Use one build for both the runtime and every guest. An old module
        # from an asset bundle may still validate but use a different ABI.
        build = build.resolve()
        modules = check_player(player)
        for key in modules:
            path = player / "games" / (key + ".zip")
            new = path.with_suffix(".tmp")
            bundle(new, path, local_file(build, key + ".wasm"))
            check_bundle(new)
            new.replace(path)
        for name in ("ispx.wasm", "javascript.js", "native.js", "ixgo/ispx.wasm", "ixgo/wasm_exec.js",
                     "compiler.worker.js", "compare.js", "compare.worker.js", "original-host.js"):
            source = build / name
            # Historical builds do not have the original-host helper. New
            # original-SPX artifacts include it and are checked before install.
            if source.is_file():
                (player / name).parent.mkdir(exist_ok=True)
                shutil.copyfile(source, player / name)
        # Old releases shipped a second host. Both modes use the measured Host.
        (player / "ispx-lite.wasm").unlink(missing_ok=True)
    catalog = player_catalog(player, commit, here.parent / "data")
    if not (player / "lab.html").exists():
        shutil.copyfile(player / "index.html", player / "lab.html")
    for name in ("index.html", "player.css", "player.js", "fps.js", "session.js", "loader.js", "assets.worker.js"):
        shutil.copyfile(here / "player" / name, player / name)
    index = player / "index.html"
    html = index.read_text()
    for asset in ("player.css", "player.js"):
        version = hashlib.sha256((player / asset).read_bytes()).hexdigest()[:12]
        html = html.replace(f'"{asset}"', f'"{asset}?v={version}"')
    index.write_text(html)
    (player / "catalog.json").write_text(json.dumps(catalog, allow_nan=False) + "\n", encoding="utf-8")


def release_files(player, destination):
    """Publish a fixed runtime and independently downloadable groups of games."""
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
    if len(sys.argv) in (4, 5) and sys.argv[1] == "--install-player":
        install_player(Path(sys.argv[2]), sys.argv[3], Path(sys.argv[4]) if len(sys.argv) == 5 else None)
        sys.exit(0)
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
