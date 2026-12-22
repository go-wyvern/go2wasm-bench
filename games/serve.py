#!/usr/bin/env python3
"""Serve the local SPX 4.0.4 release, XBP archives and optional Wasm builds."""

import argparse
import csv
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
from pathlib import Path
import re
import shutil
import zipfile

from prepare import INDEX, prepare
from session import forward_guest

MANIFEST = Path(__file__).resolve().parents[1] / "corpus" / "manifest.csv"
PROJECT = re.compile(r"/([0-9]+)/(ixgo/)?(.*)")
ROOT_ASSETS = {"/engine.zip", "/game.zip", "/engine.wasm", "/ispx.wasm"}
WEB_FILES = {
    "index.html", "runner.html", "lab/index.css", "lab/index.js", "fflate.js",
    "engine.zip", "engine.wasm", "engine.js", "engine.worker.js", "engine.png",
    "engine.apple-touch-icon.png", "engine.icon.png", "engine.audio.worklet.js",
    "engine.audio.position.worklet.js", "ispx.wasm", "game.zip", "game.js",
    "go.wasm.exec.js", "worker.message.manager.js", "keep.txt", "input-session.js", "capture.js",
}
MIME = {
    ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8", ".wasm": "application/wasm",
    ".zip": "application/zip", ".png": "image/png", ".txt": "text/plain",
}


def local_file(folder, name):
    path = (folder / name).resolve()
    if folder not in path.parents or not path.is_file():
        raise FileNotFoundError(name)
    return path


def runtime_archive(archive):
    """Keep the 90 FPS copy fast and adapt an original XBP without writing it."""
    with zipfile.ZipFile(archive) as src:
        if INDEX not in src.namelist() or src.getinfo(INDEX).file_size > 2 << 20:
            raise ValueError("project index missing or too large")
        if json.loads(src.read(INDEX)).get("maxFPS") == 90:
            return archive.open("rb")
    data = BytesIO()
    prepare(archive, data)
    data.seek(0)
    return data


def game_bundle(archive, build, game):
    """Attach the binary guest to an in-memory copy of the XBP."""
    guest = local_file(build, game + ".wasm").read_bytes()
    with runtime_archive(archive) as stream:
        data = BytesIO(stream.read())
    with zipfile.ZipFile(data) as source:
        if {"go2wasm.json", "game.wasm", "host.wasm"}.intersection(source.namelist()):
            raise ValueError("Use the original XBP without prebuilt modules")
    with zipfile.ZipFile(data, "a", compression=zipfile.ZIP_DEFLATED, compresslevel=1) as out:
        out.writestr("game.wasm", guest)
    data.seek(0)
    return data


class Player(BaseHTTPRequestHandler):
    def end_headers(self):
        for name, value in (
            ("Cross-Origin-Opener-Policy", "same-origin"),
            ("Cross-Origin-Embedder-Policy", "require-corp"),
            ("Cross-Origin-Resource-Policy", "same-origin"),
            ("X-Content-Type-Options", "nosniff"),
            ("Content-Security-Policy", "connect-src 'self' blob: data:"),
            ("X-Frame-Options", "SAMEORIGIN"),
            ("Referrer-Policy", "same-origin"),
            ("Cache-Control", "no-store"),
        ):
            self.send_header(name, value)
        super().end_headers()

    def route(self):
        host = self.headers.get("Host", "")
        if host not in self.server.hosts:
            raise PermissionError
        origin = "http://" + host
        path = self.path.partition("?")[0]
        # SPX uses absolute URLs for four assets. The referring document names
        # the project and engine, so concurrent tabs never share a global selection.
        if path in ROOT_ASSETS:
            ref = self.headers.get("Referer", "").partition("?")[0]
            if not ref.startswith(origin + "/"):
                raise PermissionError
            parent = PROJECT.fullmatch(ref[len(origin):])
            if not parent or parent[3] not in ("", "index.html", "runner.html"):
                raise PermissionError
            path = ref[len(origin):].rsplit("/", 1)[0] + path
        match = PROJECT.fullmatch(path)
        if not match or match[1] not in self.server.games:
            raise FileNotFoundError
        game, original, name = match.groups()
        name = name or "index.html"
        if name not in WEB_FILES and not (name == "javascript.js" and not original):
            raise FileNotFoundError
        # Allow links from the public showcase, never cross-origin resource reads.
        navigation = (name == "index.html" and self.headers.get("Sec-Fetch-Mode") == "navigate"
                      and self.headers.get("Sec-Fetch-Dest") == "document")
        if not navigation and (self.headers.get("Origin", origin) != origin or
                               self.headers.get("Sec-Fetch-Site") not in (None, "none", "same-origin")):
            raise PermissionError
        return game, original, name

    def resource(self, game, original, name):
        if name == "game.zip":
            archive = local_file(self.server.xbp, game + ".xbp")
            return runtime_archive(archive) if original else game_bundle(archive, self.server.build, game)
        build = self.server.build
        if not original and (build / "native.js").is_file():
            if (name == "ispx.wasm" and not (build / "ispx.wasm.build.json").is_file()
                    and (build / "ispx-lite.wasm").is_file()):
                return local_file(build, "ispx-lite.wasm").open("rb")
            if name == "javascript.js":
                return local_file(build, name).open("rb")
            if name == "game.js":
                release = local_file(self.server.web, name).read_text(encoding="utf-8")
                return BytesIO(forward_guest(release).encode() + b"\n;\n" + local_file(build, "native.js").read_bytes())
        folder = build if name == "ispx.wasm" and not original else self.server.web
        return local_file(folder, name).open("rb")

    def do_GET(self):
        try:
            game, original, name = self.route()
            stream = self.resource(game, original, name)
        except PermissionError:
            return self.send_error(403)
        except (ValueError, zipfile.BadZipFile):
            return self.send_error(422, "Expected an original XBP archive")
        except OSError:
            return self.send_error(404, "Missing project or release file")
        with stream:
            length = stream.seek(0, 2)
            stream.seek(0)
            self.send_response(200)
            self.send_header("Content-Type", MIME[Path(name).suffix])
            self.send_header("Content-Length", str(length))
            self.end_headers()
            if self.command == "GET":
                try:
                    shutil.copyfileobj(stream, self.wfile)
                except (BrokenPipeError, ConnectionResetError):
                    pass  # The player window was closed mid-download.

    do_HEAD = do_GET


def make_server(web, xbp, build, port=18747):
    web = Path(web).resolve()
    if not (web / "index.html").is_file() and (web / "web/index.html").is_file():
        web = web / "web"
    local_file(web, "index.html")
    with MANIFEST.open(encoding="utf-8", newline="") as f:
        games = {row["id"] for row in csv.DictReader(f) if row["suite"] == "favorite"}
    server = ThreadingHTTPServer(("127.0.0.1", port), Player)
    server.web, server.xbp, server.build = web, Path(xbp).resolve(), Path(build).resolve()
    server.hosts = {f"{host}:{server.server_port}" for host in ("localhost", "127.0.0.1")}
    server.games = games
    return server


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--web", required=True, type=Path, help="unpacked SPX 4.0.4 web release")
    parser.add_argument("--xbp", required=True, type=Path, help="directory of <id>.xbp archives")
    parser.add_argument("--build", required=True, type=Path, help="build directory with ispx.wasm, JS loaders and <id>.wasm")
    parser.add_argument("--port", default=18747, type=int)
    args = parser.parse_args()
    if not 1 <= args.port <= 65535 or not all(path.is_dir() for path in (args.web, args.xbp, args.build)):
        parser.error("Specify existing directories and a port from 1 to 65535")
    try:
        with make_server(args.web, args.xbp, args.build, args.port) as server:
            print(f"Open http://127.0.0.1:{server.server_port}/<id>/ or /<id>/ixgo/", flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        pass
    except OSError as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
