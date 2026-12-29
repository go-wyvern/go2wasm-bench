#!/usr/bin/env python3
"""Build a project archive for the SPX web runner.

The runner expects a single ZIP whose entries follow the SPX project layout:

  assets/...      project resources, handed to the Godot engine
  *.spx/*.xgo     XGo sources, compiled by the Host
  *.json          project metadata, also handed to the Host
  game.wasm.br    a Brotli-compressed precompiled Guest

The runner expands `game.wasm.br` to `game.wasm` before handing the file map to
the Host. `game.wasm` is the key the Host looks for, so a precompiled project
never needs the XGo compiler in the Host.

The archive keeps the guest under its original name inside assets/ and adds a
root-level game.wasm.br. The runner expands that entry, so the engine still
sees the original resource layout.
"""
import argparse
import json
import pathlib
import shutil
import subprocess
import sys
import zipfile


def read_guest(path: pathlib.Path) -> bytes:
    """Read a compiled Guest, decompressing brotli-compressed copies.

    Validate and read a compiled Guest. The archive writer compresses it below.
    """
    data = path.read_bytes()
    if path.suffix == ".br":
        if shutil.which("brotli") is None:
            raise SystemExit(f"brotli is required to read {path}")
        data = subprocess.run(
            ["brotli", "-d", "-c", str(path)], check=True, stdout=subprocess.PIPE
        ).stdout
    if data[:4] != b"\x00asm":
        raise SystemExit(f"{path} is not a WebAssembly module")
    return data


def brotli_guest(data: bytes, label: str) -> bytes:
    if shutil.which("brotli") is None:
        raise SystemExit("brotli is required to write game.wasm.br")
    result = subprocess.run(
        ["brotli", "-q", "11", "-c"], input=data, check=True, stdout=subprocess.PIPE
    ).stdout
    if not result:
        raise SystemExit(f"brotli produced an empty Guest for {label}")
    return result


def normalize_project_metadata(name: str, data: bytes, max_fps: int) -> bytes:
    """Keep the online project metadata at the selected frame-rate cap."""
    if name != "assets/index.json":
        return data
    try:
        metadata = json.loads(data)
    except (UnicodeDecodeError, json.JSONDecodeError):
        return data
    if not isinstance(metadata, dict):
        return data
    metadata["maxFPS"] = max_fps
    return json.dumps(metadata, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--guest", required=True, help="precompiled Guest wasm")
    parser.add_argument("--assets", required=True, help="zip with the project resources")
    parser.add_argument("--out", required=True, help="output project archive")
    parser.add_argument(
        "--main",
        default="main.spx",
        help="name of the placeholder source file (default: main.spx)",
    )
    parser.add_argument(
        "--max-fps",
        type=int,
        default=30,
        help="maxFPS written to assets/index.json (default: 30)",
    )
    args = parser.parse_args()

    guest = pathlib.Path(args.guest)
    assets = pathlib.Path(args.assets)
    out = pathlib.Path(args.out)
    if not guest.is_file():
        raise SystemExit(f"guest wasm not found: {guest}")
    guest_wasm = read_guest(guest)
    if not assets.is_file():
        raise SystemExit(f"asset archive not found: {assets}")

    out.parent.mkdir(parents=True, exist_ok=True)
    names = []
    with zipfile.ZipFile(assets) as source, zipfile.ZipFile(
        out, "w", zipfile.ZIP_DEFLATED, compresslevel=6
    ) as target:
        for info in source.infolist():
            if info.is_dir():
                continue
            name = info.filename
            # Keep the resource layout the engine expects, but never let a
            # resource shadow the root-level guest.
            # Some downloaded SPX archives already contain the placeholder
            # main.spx. Avoid writing it twice because fflate rejects duplicate
            # ZIP entries during browser-side extraction.
            if name in {"game.wasm", "game.wasm.br", args.main}:
                continue
            target.writestr(
                name, normalize_project_metadata(name, source.read(info), args.max_fps)
            )
            names.append(name)
        target.writestr("game.wasm.br", brotli_guest(guest_wasm, str(guest)))
        names.append("game.wasm.br")
        # The Host needs at least one project file to consider the project
        # loaded; an empty .spx keeps it from trying to compile anything.
        target.writestr(args.main, b"")
        names.append(args.main)

    summary = {"entries": len(names), "guest": str(guest), "out": str(out)}
    print(json.dumps(summary, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
