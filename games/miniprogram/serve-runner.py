#!/usr/bin/env python3
"""Serve the mini-program runner with the headers required by Brotli WASM."""

from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import os


ROOT = Path(__file__).resolve().parent / "cdn" / "runner"
HOST = os.environ.get("RUNNER_HOST", "127.0.0.1")
PORT = int(os.environ.get("RUNNER_PORT", "8788"))


class RunnerHandler(SimpleHTTPRequestHandler):
    def guess_type(self, path):
        if path.split("?", 1)[0].endswith(".wasm.br"):
            return "application/wasm"
        return super().guess_type(path)

    def end_headers(self):
        if self.path.split("?", 1)[0].endswith(".wasm.br"):
            self.send_header("Content-Encoding", "br")
        super().end_headers()


def main():
    handler = partial(RunnerHandler, directory=str(ROOT))
    server = ThreadingHTTPServer((HOST, PORT), handler)
    print(f"Serving {ROOT}")
    print(f"Open http://{HOST}:{PORT}/index.html?v=touch-controls-v3&gameId=1113579491")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping runner server")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
