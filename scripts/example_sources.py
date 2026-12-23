"""Regenerate the Pages source index for the fixed Go examples with Go 1.26.0."""
import csv
import os
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]


def main():
    env = dict(os.environ, GOTOOLCHAIN="go1.26.0", GOOS="js", GOARCH="wasm", CGO_ENABLED="0")
    with (ROOT / "suite/examples-go1.26.0.csv").open() as f:
        cases = list(csv.DictReader(f))
    packages = sorted({row["package"] for row in cases})
    template = '{{.ImportPath}}\t{{.Dir}}\t{{join .TestGoFiles " "}} {{join .XTestGoFiles " "}}'
    output = subprocess.check_output(["go", "list", "-f", template, *packages], env=env, text=True)
    refs = {}
    for line in output.splitlines():
        package, directory, files = line.split("\t")
        for name in files.split():
            source = (Path(directory) / name).read_text()
            for number, text in enumerate(source.splitlines(), 1):
                match = re.match(r"^func\s+(Example\w*)\s*\(", text)
                if match:
                    key = package + "." + match[1]
                    if key in refs:
                        raise ValueError("ambiguous example source " + key)
                    refs[key] = f"{name}#L{number}"
    keys = [row["package"] + "." + row["example"] for row in cases]
    rows = [(key, refs[key]) for key in keys]
    with (ROOT / "data/go1.26.0-examples.csv").open("w", newline="") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(["name", "source"])
        writer.writerows(rows)


if __name__ == "__main__":
    main()
