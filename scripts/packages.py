"""Compile version-pinned modules, execute their checks and measure the bytes."""
import gzip
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent.parent
PACKAGES = ROOT / "packages"


def command(*args, cwd=PACKAGES, timeout=120):
    return subprocess.run(args, cwd=cwd, check=True, timeout=timeout,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True).stdout.strip()


def measure(cli, folder, output):
    source = (folder / "main.go").read_text()
    pkg = re.search(r'import \w+ "([^"]+)"', source)[1]
    name, version = next((key, val) for key, val in re.findall(
        r'\s+(\S+) (v\S+)', (PACKAGES / "go.mod").read_text())
        if pkg == key or pkg.startswith(key + "/"))
    row = dict(name=folder.name, package=pkg, module=name, version=version)
    # The wrapper checks an actual result, both natively and in the saved module.
    stage = "native"
    try:
        command("go", "run", "-mod=vendor", "./" + folder.name)
        stage = "compile"
        command(cli, "build", "-o", output, folder)
        data = output.read_bytes()
        row.update(bytes=len(data), gzip=len(gzip.compress(data, compresslevel=9, mtime=0)))
        stage = "execute"
        result = command(cli, "run", "-func", "Check", output, timeout=30)
        row["result"] = "pass" if result == "1" else "mismatch"
    except subprocess.TimeoutExpired:
        row["result"] = stage + "_timeout"
    except subprocess.CalledProcessError as exc:
        row["result"] = stage + "_error"
        print(folder.name, exc.stderr[:500], file=sys.stderr)
    return row


def main(compiler, report):
    os.environ.update(GOWORK="off", CGO_ENABLED="0", GOTOOLCHAIN="go1.26.0")
    command("go", "mod", "vendor")
    with tempfile.TemporaryDirectory() as tmp:
        cli = Path(tmp) / "go2wasm"
        command("go", "build", "-o", cli, "./cmd/go2wasm", cwd=compiler, timeout=600)
        rows = []
        for file in sorted(PACKAGES.glob("*/main.go")):
            row = measure(cli, file.parent, Path(tmp) / (file.parent.name + ".wasm"))
            print(row, flush=True)
            rows.append(row)
        report.parent.mkdir(exist_ok=True, parents=True)
        report.write_text(json.dumps(rows, indent=2) + "\n")
        if not rows or not any(r["result"] == "pass" for r in rows):
            raise SystemExit("No open-source probes passed")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve())
