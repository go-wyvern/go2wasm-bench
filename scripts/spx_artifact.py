#!/usr/bin/env python3
"""Select and verify the original-SPX build artifact used by Pages.

The SPX browser workflow publishes the Host and Guests that produced its
``games.json`` report. Pages must install those exact bytes instead of
rebuilding a possibly different runner checkout.
"""
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import sys
import zipfile


REPO = "go-wyvern/go2wasm"
ARCHITECTURE = "original-spx-host-guest-v1"
SHA = re.compile(r"^[0-9a-f]{40}$")
DIGEST = re.compile(r"^[0-9a-f]{64}$")


def api(path, *, binary=False):
    result = subprocess.run(["gh", "api", f"repos/{REPO}/{path}"],
                            check=True, stdout=subprocess.PIPE)
    return result.stdout if binary else json.loads(result.stdout)


def reports(root):
    folder = Path(root) / "data/runner-games"
    for path in folder.glob("*.json"):
        if not SHA.fullmatch(path.stem):
            continue
        try:
            report = json.loads(path.read_text())
            provenance = report.get("provenance", {})
            if (provenance.get("architecture") != ARCHITECTURE
                    or report.get("browserCompile", {}).get("protocol") != "paired-ispx-v1"):
                continue
            compiler = report.get("go2wasm", path.stem)
            run = report.get("runtimeConfig", {}).get("runId")
            if not SHA.fullmatch(compiler) or not isinstance(run, int) or run <= 0:
                continue
            yield path, report
        except (OSError, ValueError, TypeError, json.JSONDecodeError):
            continue


def select(root):
    candidates = list(reports(root))
    if not candidates:
        raise SystemExit("no verified paired SPX Host measurements are available")
    path, report = max(candidates, key=lambda item: (
        int(report_time(item[1])), item[1]["runtimeConfig"]["runId"]))
    return {"report": str(path), "compiler": report["go2wasm"],
            "run": report["runtimeConfig"]["runId"],
            "bench": report.get("provenance", {}).get("benchSHA"),
            "architecture": ARCHITECTURE}


def report_time(report):
    value = report.get("compilerCommitTime")
    return value if isinstance(value, int) else 0


def extract_safe(data, destination):
    destination = Path(destination).resolve()
    destination.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        for info in archive.infolist():
            name = Path(info.filename)
            target = (destination / name).resolve()
            if name.is_absolute() or destination not in target.parents or info.is_dir():
                raise ValueError(f"unsafe SPX artifact path: {info.filename}")
            if info.file_size > 512 << 20:
                raise ValueError("oversized SPX build artifact")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive.read(info))


def download(selection, destination):
    selected = json.loads(selection) if isinstance(selection, str) else selection
    compiler, run = selected["compiler"], selected["run"]
    if not SHA.fullmatch(compiler) or not isinstance(run, int) or run <= 0:
        raise ValueError("invalid original-SPX selection")
    artifacts = api(f"actions/runs/{run}/artifacts")["artifacts"]
    name = f"spx-build-{compiler}"
    matches = [item for item in artifacts if item.get("name") == name and not item.get("expired")]
    if len(matches) != 1:
        raise ValueError(f"expected one live {name} artifact in run {run}")
    item = matches[0]
    data = api(f"actions/artifacts/{int(item['id'])}/zip", binary=True)
    if item.get("digest") != "sha256:" + hashlib.sha256(data).hexdigest():
        raise ValueError("SPX build archive digest differs from GitHub Actions")
    extract_safe(data, destination)


def digest(path):
    data = Path(path).read_bytes()
    return len(data), hashlib.sha256(data).hexdigest()


def check_file(path, record, label):
    size, sha = digest(path)
    if record.get("bytes") not in (None, size) or record.get("size") not in (None, size):
        raise ValueError(f"{label}: size differs from report")
    if record.get("sha256") not in (None, sha) or record.get("sha") not in (None, sha):
        raise ValueError(f"{label}: SHA-256 differs from report")
    return size, sha


def verify(selection, build):
    selected = json.loads(selection) if isinstance(selection, str) else selection
    report = json.loads(Path(selected["report"]).read_text())
    provenance = report.get("provenance", {})
    if provenance.get("architecture") != ARCHITECTURE or report.get("go2wasm") != selected["compiler"]:
        raise ValueError("report is not the selected original-SPX build")
    build = Path(build)
    compiled = json.loads((build / "compiled.json").read_text())
    if (compiled.get("provenance") != provenance or compiled.get("go2wasm") != selected["compiler"]
            or selected["bench"] != provenance.get("benchSHA")
            or selected["run"] != report["runtimeConfig"]["runId"]):
        raise ValueError("selected SPX build and browser measurement have different sources")
    host = build / "ispx.wasm"
    host_record = report.get("hosts", {}).get("go2wasm", {})
    if host_record.get("status") != "ok":
        raise ValueError("selected report has no successful go2wasm Host")
    check_file(host, host_record, "ispx.wasm")
    files = provenance.get("artifactFiles", {})
    timing = report.get("browserCompile", {})
    if (timing.get("protocol") != "paired-ispx-v1"
            or timing.get("compilerSHA256") != host_record["sha256"]
            or "ixgo/wasm_exec.js" not in files or "ixgo/ispx.wasm" not in files
            or timing.get("ixgoHostSHA256") != files["ixgo/ispx.wasm"]["sha256"]):
        raise ValueError("timed SPX Hosts differ from the selected build")
    for name, record in files.items():
        path = build / name
        if not path.is_file():
            raise ValueError(f"missing original-SPX runtime artifact {name}")
        check_file(path, record, name)
    rows = {row["id"]: row for row in report.get("games", [])}
    for game, row in rows.items():
        path = build / f"{game}.wasm"
        if row.get("wasmStatus") != "ok" or not path.is_file():
            raise ValueError(f"missing original-SPX Guest {game}")
        check_file(path, {"bytes": row.get("wasmBytes"), "sha256": row.get("wasmSHA256")},
                   f"Guest {game}")
    return selected


def main():
    if len(sys.argv) < 3:
        raise SystemExit("usage: spx_artifact.py select ROOT | download JSON DEST | verify JSON BUILD")
    command = sys.argv[1]
    if command == "select" and len(sys.argv) == 3:
        print(json.dumps(select(sys.argv[2]), separators=(",", ":")))
    elif command == "download" and len(sys.argv) == 4:
        download(sys.argv[2], sys.argv[3])
    elif command == "verify" and len(sys.argv) == 4:
        verify(sys.argv[2], sys.argv[3])
    else:
        raise SystemExit("invalid arguments")


if __name__ == "__main__":
    main()
