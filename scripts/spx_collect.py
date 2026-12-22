"""Read SPX results produced by the compiler repository's main workflow."""
from datetime import datetime, timedelta, timezone
import io
import json
import re
import subprocess
import zipfile

from collect import REPO, api

WORKFLOW = ".github/workflows/spx.yml"
MAX_SIZE = 2 << 20


def pages(query, key):
    page = 1
    while True:
        rows = api(f"{query}per_page=100&page={page}")[key]
        yield from rows
        if len(rows) < 100:
            return
        page += 1


def completed_runs():
    since = (datetime.now(timezone.utc) - timedelta(days=30)).date()
    query = f"workflows/spx.yml/runs?branch=main&status=completed&created=%3E%3D{since}&"
    try:
        for run in pages(query, "workflow_runs"):
            # A multi-commit push can have successful jobs even when a sibling failed.
            if (run["event"] in ("push", "workflow_dispatch") and run["head_branch"] == "main"
                    and (run.get("head_repository") or {}).get("full_name") == REPO
                    and run["path"] == WORKFLOW and run["status"] == "completed"
                    and run["conclusion"] in ("success", "failure")
                    and re.fullmatch("[a-f0-9]{40}", run["head_sha"])):
                yield run
    except subprocess.CalledProcessError as exc:
        # The first Pages deployment can precede installation of the upstream workflow.
        if not re.search(rb'"status"\s*:\s*"?404\b', exc.output or b""):
            raise
        print("SPX workflow not available yet")


def commit_time(sha, head):
    # A push may test more than its tip. Require an ancestor of that exact
    # workflow head, independent of where main points when Pages collects it.
    def fetch(path):
        return json.loads(subprocess.check_output(["gh", "api", f"repos/{REPO}/{path}"]))

    if sha == head:
        commit = fetch(f"commits/{sha}")
    else:
        comparison = fetch(f"compare/{sha}...{head}?per_page=1")
        if comparison["merge_base_commit"]["sha"] != sha:
            raise ValueError(f"SPX compiler {sha} is not an ancestor of {head}")
        commit = comparison["base_commit"]
    if commit["sha"] != sha:
        raise ValueError(f"unexpected compiler commit for {sha}")
    date = commit["commit"]["committer"]["date"]
    return int(datetime.fromisoformat(date.replace("Z", "+00:00")).timestamp())


def download(item):
    if item["size_in_bytes"] > MAX_SIZE:
        raise ValueError("oversized SPX artifact")
    data = api(f"artifacts/{int(item['id'])}/zip", binary=True)
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        if z.namelist() != ["games.json"] or z.getinfo("games.json").file_size > MAX_SIZE:
            raise ValueError("expected just one bounded games.json in SPX artifact")
        return json.loads(z.read("games.json"))


def mirror(root, sha, run, item, validate):
    path = root / "data/runner-games" / (sha + ".json")
    stored = (0, 0)
    if path.exists():
        old = json.loads(path.read_text())["runtimeConfig"]
        stored = (old["runId"], old["attempt"])
        if stored >= (run["id"], run["run_attempt"]) or old.get("artifactId") == item["id"]:
            return

    report = download(item)
    validate(report, sha, runner=True)
    config = report["runtimeConfig"]
    attempt = config["attempt"]
    # Re-running only failed matrix jobs retains earlier successful artifacts.
    prior = (attempt < run["run_attempt"] and item.get("created_at")
             and item["created_at"] < run.get("run_started_at", ""))
    if config["runId"] != run["id"] or (attempt != run["run_attempt"] and not prior):
        raise ValueError(f"{sha}: report does not match the SPX workflow run and attempt")
    if stored >= (run["id"], attempt):
        return
    if report["compilerCommitTime"] != commit_time(sha, run["head_sha"]):
        raise ValueError(f"{sha}: inconsistent compiler commit time")
    if config.get("workload") in ("gameplay-v1", "gameplay-v2", "gameplay-v3"):
        recordings = json.loads((root / "games/browser/inputs.json").read_text())
    else:
        # Keep the original suite reproducible when collecting a delayed run.
        recordings = {"18756724", "419979618", "196338878", "26831455", "70814570",
                      "355959735", "122887581", "211393717", "329220332", "103746364"}
    replayed = {g["id"] for g in report["games"] if g.get("replay")}
    available = set(recordings) | {"30746682"}
    # Old runs measured every scenario. A scoped run must contain exactly
    # the games declared by that build, even after later reviews change.
    expected = set(report.get("provenance", {}).get("ciGames", available))
    if not expected or not expected <= available or replayed != expected:
        raise ValueError(f"{sha}: expected every selected SPX input replay")

    config["artifactId"] = item["id"]
    payload = json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    path.parent.mkdir(exist_ok=True, parents=True)
    path.write_text(payload)
    print("Archived SPX", sha, run["id"], attempt)


def collect(root, validate):
    # List artifacts once across runs. Scanning the entire retention period
    # also recovers delayed reports and retries of older compiler commits.
    runs = {r["id"]: r for r in completed_runs()}
    if not runs:
        return
    for item in pages("artifacts?", "artifacts"):
        match = re.fullmatch(r"spx-([0-9a-f]{40})", item["name"])
        if not match or item["expired"]:
            continue
        source = item.get("workflow_run") or {}
        run = runs.get(source.get("id"))
        if not run:
            continue
        if source["head_branch"] != "main" or source["head_sha"] != run["head_sha"]:
            raise ValueError("SPX artifact belongs to another revision")
        mirror(root, match[1], run, item, validate)
