#!/usr/bin/env python3
"""Run the published SPX suite in local Chrome and append a single benchmark to Pages."""
import argparse
import base64
import csv
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

import spx_artifact
from local_results import validate_local

ROOT = Path(__file__).resolve().parents[1]
REPO = "go-wyvern/go2wasm-bench"
ARCHIVE = "data/local-games"
sys.path.insert(0, str(ROOT / "games"))


def github(path, *options, body=None):
    return subprocess.check_output(["gh", "api", f"repos/{REPO}/{path}", *options], input=body)


def resolve(rows, prefix):
    if prefix and not re.fullmatch("[a-f0-9]{7,40}", prefix):
        raise ValueError("pass at least seven hexadecimal characters of the go2wasm commit")
    candidates = [r for r in rows if r["compiler"].startswith(prefix or "")]
    if not candidates or (prefix and len(candidates) != 1):
        raise ValueError("expected one archived SPX build for this commit, try a longer SHA or wait for CI")
    return max(candidates, key=lambda r: (r["time"], r["run"]))


def select(prefix):
    # Read upstream even if this checkout predates the last Pages bot commit.
    ref = subprocess.check_output(["git", "rev-parse", "FETCH_HEAD"], text=True).strip()
    files = subprocess.check_output(["git", "ls-tree", "-r", "--name-only", ref,
                                     "data/runner-games", ARCHIVE], text=True).splitlines()
    rows = []
    for file in files:
        if not re.fullmatch(r"data/runner-games/[a-f0-9]{40}\.json", file):
            continue
        if prefix and not Path(file).stem.startswith(prefix):
            continue
        report = json.loads(subprocess.check_output(["git", "show", f"{ref}:{file}"]))
        if (report.get("provenance", {}).get("architecture") == spx_artifact.ARCHITECTURE
                and report.get("browserCompile", {}).get("protocol") == "paired-ispx-v1"
                and report["runtimeConfig"].get("workload") == "gameplay-v3"):
            rows.append(dict(compiler=report["go2wasm"], time=report["compilerCommitTime"],
                             run=report["runtimeConfig"]["runId"], bench=report["provenance"]["benchSHA"],
                             architecture=spx_artifact.ARCHITECTURE, report=file, source=report))
    selected = resolve(rows, prefix)
    sha = selected["compiler"]
    if f"{ARCHIVE}/{sha}.json" in files or (ROOT / ARCHIVE / (sha + ".json")).exists():
        raise ValueError(f"{sha} already has a local Chrome benchmark. No overwrite allowed.")
    return selected


def run_browsers(work, sha):
    """Run serially so different games never compete for the GPU.

    Save all three paired rounds together. On interruption the same checkout can
    reuse completed games. The join step checks module and browser identity.
    """
    env = dict(os.environ, SPX_LOCAL_CHROME="1", SPX_HEADED="0")
    env.pop("SPX_REPLAY_DIR", None)
    if subprocess.run(["node", "-e", "require('playwright-core')"], env=env,
                      stderr=subprocess.DEVNULL).returncode:
        tools = work / "tools"
        subprocess.run(["npm", "install", "--prefix", tools, "--no-save", "--ignore-scripts",
                        "playwright-core@1.66.1"], check=True)
        env["NODE_PATH"] = str(tools / "node_modules")
    with (work / "manifest.csv").open(newline="") as stream:
        rows = list(csv.DictReader(stream))
    cache = ROOT / "out/local-chrome" / sha
    cache.mkdir(parents=True, exist_ok=True)
    parts = work / "parts"
    parts.mkdir(exist_ok=True)
    for i, row in enumerate(rows, 1):
        game = row["id"]
        name = f"spx-part-{sha}-60-{game}"
        dest = cache / name
        print(f"[{i}/{len(rows)}] {game}", "cached" if dest.exists() else "Chrome", flush=True)
        if not dest.exists():
            with tempfile.TemporaryDirectory(dir=cache) as temp:
                part = Path(temp)
                for key in ("payload", "xbp"):
                    (part / key).symlink_to(work / key, target_is_directory=True)
                with (part / "manifest.csv").open("w", newline="") as stream:
                    writer = csv.DictWriter(stream, fieldnames=row.keys())
                    writer.writeheader()
                    writer.writerow(row)
                subprocess.run(["bash", "games/ci-browser.sh", part, sha], check=True, env=env)
                result = part / "results"
                for trial in ("browser", "ixgo", "ixgo-2", "ixgo-3", "go2wasm", "go2wasm-2", "go2wasm-3"):
                    sample = result / (trial + ".json")
                    data = json.loads(sample.read_bytes())
                    entry, = data["games"]
                    if entry["id"] != game or entry.get("status", "ok") != "ok":
                        raise ValueError(f"{sample.name}: {game} failed, no report published")
                result.rename(dest)
        link = parts / name
        if not link.exists():
            link.symlink_to(dest, target_is_directory=True)


def measure(work, selected, reference):
    import ci_report
    sha = selected["compiler"]
    payload = work / "payload"
    payload.mkdir()
    # Use the actual CI modules, official ixgo release, Go sources and timing Workers.
    spx_artifact.download(selected, payload)
    spx_artifact.verify(selected, payload / "build")
    subprocess.run(["bash", "games/ci-inputs.sh", work, "--reviewed"], check=True)
    run_browsers(work, sha)
    report = ci_report.combine(work, sha, None, None, local=True)
    validate_local(report, reference)
    ci_report.summarize(report)
    return report


def upload(sha, report):
    # A create request without a file SHA cannot overwrite a concurrent submission.
    raw = (json.dumps(report, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n").encode()
    body = dict(branch="main", message=f"Record local Chrome benchmark for {sha[:12]}",
                content=base64.b64encode(raw).decode())
    result = github(f"contents/{ARCHIVE}/{sha}.json", "--method", "PUT", "--input", "-",
                    body=json.dumps(body).encode())
    print("Uploaded", json.loads(result)["commit"]["html_url"])
    print("Pages after deployment: https://go-wyvern.github.io/go2wasm-bench/games.html?env=local&to=" + sha)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("commit", nargs="?", help="go2wasm SHA or prefix, default latest archived SPX run")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="check selection and duplicates without measuring or uploading")
    mode.add_argument("--no-push", action="store_true", help="measure and save locally only")
    mode.add_argument("--upload-only", action="store_true", help="publish an already measured, unpublished local report")
    args = parser.parse_args()
    if not args.upload_only and sys.platform not in ("darwin", "linux"):
        parser.error("local Chrome measurement requires macOS or Linux")
    os.chdir(ROOT)
    subprocess.run(["git", "fetch", "-q", "--no-tags", "origin", "main"], check=True)
    selected = select(args.commit)
    sha = selected["compiler"]
    reference = selected.pop("source")
    from ci_games import selection
    reviewed, _ = selection()
    if [row["id"] for row in reviewed] != reference["provenance"]["ciGames"]:
        raise ValueError("this checkout and the requested benchmark have different Favorite lists")
    cache = ROOT / "out/local-chrome" / (sha + ".json")
    if not args.upload_only and cache.exists():
        raise ValueError(f"already measured {sha} locally. Use --upload-only {sha} to publish it.")
    print(f"Local Chrome · go2wasm {sha} · {len(reviewed)} games · 3 paired rounds · 60 Hz", flush=True)
    if args.upload_only:
        if not cache.is_file():
            raise ValueError(f"no saved local report for {sha}")
        report = json.loads(cache.read_bytes())
        validate_local(report, reference)
    else:
        artifacts = spx_artifact.api(f"actions/runs/{selected['run']}/artifacts")["artifacts"]
        if not any(a["name"] == f"spx-build-{sha}" and not a["expired"] for a in artifacts):
            raise ValueError("SPX build is missing or expired. Choose a commit with a retained build.")
        if args.check:
            return
        cache.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="local-chrome-") as name:
            work = Path(name)
            source = work / "reference.json"
            source.write_text(json.dumps(reference))
            selected["report"] = str(source)
            report = measure(work, selected, reference)
            with cache.open("x", encoding="utf-8") as stream:
                json.dump(report, stream, allow_nan=False)
            print("Saved", cache)
    if not args.no_push:
        upload(sha, report)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError, RuntimeError) as error:
        sys.exit(f"local-chrome: {error}")
