"""Mirror verified reports from the compiler's public, main-branch CI runs."""
from datetime import datetime, timedelta, timezone
import io
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import zipfile

from summary import summarize

REPO = "go-wyvern/go2wasm"
ROOT = Path(__file__).resolve().parents[1] / "reports"
FILES = ("summary.json", "testdir.csv", "examples.csv", "packages.json")
OPTIONAL = ("stdlib.csv", "examples-extra.csv")


def api(path, *, binary=False):
    data = subprocess.check_output(["gh", "api", f"repos/{REPO}/actions/{path}"])
    return data if binary else json.loads(data)


def coverage(artifact):
    raw = api(f"artifacts/{int(artifact['id'])}/zip", binary=True)
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        if z.getinfo("coverage.out").file_size > 64 << 20:
            raise ValueError("oversized coverage profile")
        profile = z.read("coverage.out").decode().splitlines()
    # -coverpkg records a block once for each binary. Count each statement once.
    blocks = {}
    for line in profile[1:]:
        key, statements, count = line.rsplit(" ", 2)
        blocks[key] = (int(statements), int(count) > 0 or blocks.get(key, (0, False))[1])
    return dict(covered=sum(n for n, ok in blocks.values() if ok), total=sum(n for n, _ in blocks.values()))


def mirror(run, artifact, profile):
    sha = run["head_sha"]
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        data = api(f"artifacts/{int(artifact['id'])}/zip", binary=True)
        # Never extract arbitrary archive paths or execute code in a report.
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            names = z.namelist()
            # Old failed matrix jobs could upload just packages.json. Keep
            # the last verified report and continue to independent SPX runs.
            if run["conclusion"] == "failure" and "summary.json" not in names:
                print(f"::warning::Skipping incomplete benchmark for {sha} (run {run['id']})")
                return
            for name in (*FILES, *OPTIONAL):
                if name in OPTIONAL and name not in names:
                    continue  # Missing suites must also be absent from the summary.
                if names.count(name) != 1:
                    raise ValueError(f"missing or duplicate result: {name}")
                info = z.getinfo(name)
                if info.file_size > 8 << 20:
                    raise ValueError("oversized result")
                (folder / name).write_bytes(z.read(info))
        downloaded_summary = json.loads((folder / "summary.json").read_text())
        expected_summary = summarize(folder, sha)
        # New benchmark artifacts carry the exact bench checkout as
        # provenance. Keep validating the ordinary summary fields while
        # allowing this additive metadata field.
        if downloaded_summary.get("benchSHA") is not None:
            if not re.fullmatch("[0-9a-f]{40}", downloaded_summary["benchSHA"]):
                raise ValueError("invalid bench SHA in summary")
            downloaded_summary = dict(downloaded_summary)
            downloaded_summary.pop("benchSHA")
        if expected_summary != downloaded_summary:
            raise ValueError("the summary does not match the downloaded data")
        meta = dict(id=run["id"], date=run["created_at"], platform="linux/amd64",
                    attempt=run["run_attempt"], conclusion=run["conclusion"])
        # Rebuilding an older revision must not move it ahead of newer commits.
        commit_time = (run.get("head_commit") or {}).get("timestamp")
        if commit_time:
            meta["committedAt"] = datetime.fromisoformat(commit_time.replace("Z", "+00:00")).astimezone(
                timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        if profile:
            meta["coverage"] = coverage(profile)
        (folder / "run.json").write_text(json.dumps(meta, indent=2) + "\n")
        shutil.copytree(folder, ROOT / sha, dirs_exist_ok=True)
        for name in OPTIONAL:
            if not (folder / name).exists():
                (ROOT / sha / name).unlink(missing_ok=True)
    print("Archived", sha, run["id"])


def completed_runs():
    # The compiler workflow retains reports for 30 days. Read beyond the
    # first page so a publishing delay cannot hide a busy day of builds.
    since = (datetime.now(timezone.utc) - timedelta(days=30)).date()
    query = f"workflows/ci.yml/runs?branch=main&status=completed&created=%3E%3D{since}&per_page=100"
    page = 1
    while True:
        runs = api(f"{query}&page={page}")["workflow_runs"]
        yield from runs
        if len(runs) < 100:
            return
        page += 1


def main():
    # One report per SHA. Never publish PR artifacts or replace a newer rerun.
    for run in completed_runs():
        sha = run["head_sha"]
        if (run["event"] not in ("push", "workflow_dispatch") or
                run["head_branch"] != "main" or (run.get("head_repository") or {}).get("full_name") != REPO or
                not re.fullmatch("[0-9a-f]{40}", sha) or run["conclusion"] not in ("success", "failure")):
            continue
        path = ROOT / sha / "run.json"
        if path.exists():
            old = json.loads(path.read_text())
            if (old.get("id") or 0, old.get("attempt", 0)) >= (run["id"], run["run_attempt"]):
                continue
        items = api(f"runs/{run['id']}/artifacts")["artifacts"]
        for item in items:
            if item["name"] == f"benchmark-{sha}" and not item["expired"]:
                profile = next((a for a in items if a["name"] == "coverage" and not a["expired"]), None)
                mirror(run, item, profile)
                break


if __name__ == "__main__":
    main()
