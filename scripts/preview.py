"""Publish the latest smoke-tested main build independently of replay reports."""
import argparse
import json
from pathlib import Path
import re
import shutil
import sys
import subprocess
import time

from publication import ROOT, read, write
from spx_artifact import REPO, SHA, api, check_file
sys.path.insert(0, str(ROOT / "games"))
from report import module, original_provenance

WORKFLOW = ".github/workflows/spx.yml"
SMOKE = "Exercise build, run and rebuild on the same SPX Host"
CATALOG = "https://go-wyvern.github.io/go2wasm-bench/play/catalog.json"


def ready(run, jobs):
    """The build job uploads one matched Host/Guest set before Chrome starts."""
    sha = run["head_sha"]
    if (run["event"] != "push" or run["head_branch"] != "main" or run["path"] != WORKFLOW
            or (run.get("head_repository") or {}).get("full_name") != REPO or not SHA.fullmatch(sha)):
        return None
    revisions = [w["sha"] for w in run.get("referenced_workflows", [])
                 if SHA.fullmatch(w["sha"]) and
                 w["path"] == "go-wyvern/go2wasm-bench/" + WORKFLOW + "@" + w["sha"]]
    if len(revisions) != 1:
        return None
    for job in jobs:
        if (job["name"] == f"games ({sha}) / build" and job["head_sha"] == sha
                and job["conclusion"] == "success"
                and any(s["name"] == SMOKE and s["conclusion"] == "success" for s in job["steps"])):
            return dict(run=run["id"], compiler=sha, bench=revisions[0])
    return None


def choose(runs, deployed, fetch_jobs):
    # Never roll back to a previous build when an older benchmark finishes.
    for run in sorted(runs, key=lambda item: item["id"], reverse=True):
        if run["id"] < deployed["runId"]:
            break
        candidate = ready(run, fetch_jobs(run["id"]))
        if candidate:
            return candidate
    raise ValueError("no approved main build at or after the deployed player")


def select(site, scheduled):
    url = f"{CATALOG}?v={time.time_ns()}"
    deployed = json.loads(subprocess.check_output(["curl", "-fsSL", "--retry", "3", "--max-time", "40", url]))
    runs = api("actions/workflows/spx.yml/runs?branch=main&event=push&per_page=20")["workflow_runs"]
    if scheduled and deployed.get("siteRevision") == site and all(r["id"] <= deployed["runId"] for r in runs):
        return None
    if not any(run["id"] == deployed["runId"] for run in runs):
        runs.append(api(f"actions/runs/{deployed['runId']}"))
    selected = choose(runs, deployed,
                      lambda run: api(f"actions/runs/{run}/jobs?per_page=100")["jobs"])
    if scheduled and deployed.get("siteRevision") == site and deployed["runId"] == selected["run"]:
        return None
    return dict(selected, site=site)


def verify(selection, build):
    compiled = read(build / "compiled.json")
    if compiled["go2wasm"] != selection["compiler"]:
        raise ValueError("unexpected player compiler")
    provenance = original_provenance(compiled, build, selection["bench"])
    rows = {row["id"]: row for row in compiled["games"]}
    if len(rows) != len(compiled["games"]) or set(rows) != set(provenance["ciGames"]):
        raise ValueError("incomplete player build")
    return provenance, rows


def install(selection, build, player, site):
    provenance, rows = verify(selection, build)
    report = read(site / "api/games.json")
    approved = {g["id"] for g in report["games"]}
    catalog = read(player / "catalog.json")
    host = provenance["host"]
    if (catalog["commit"] != selection["compiler"] or catalog["liveCommit"] != catalog["commit"]
            or catalog["runtime"]["ispx.wasm"] != host or module(player / "ispx.wasm") != host
            or not approved or {g["id"] for g in catalog["games"]} != approved
            or len(catalog["games"]) != len(approved)):
        raise ValueError("player catalog differs from build or approved games")
    measured = catalog["commit"] == report["go2wasm"] and selection["run"] == report["runtimeConfig"]["runId"]
    if measured and report["provenance"] != provenance:
        raise ValueError("published measurements disagree with the selected build")
    catalog["benchmarkCommit"] = report["go2wasm"]
    if measured:
        catalog["publication"] = report["publication"]
    else:
        catalog.pop("benchmark", None)
    reported = {g["id"]: g for g in report["games"]}
    for g in catalog["games"]:
        key = g["id"]
        row = rows[key]
        if (not re.fullmatch(r"[0-9]+", key) or row["wasmStatus"] != "ok"
                or row["wasmSHA256"] != g["wasmSHA256"] or row["wasmBytes"] != g["wasmBytes"]):
            raise ValueError(f"unverified guest {key}")
        if measured and reported[key]["wasmSHA256"] != row["wasmSHA256"]:
            raise ValueError(f"reported guest differs from build for {key}")
        module(player / "games" / (key + ".wasm"), (row, "wasm"))
        g["compilerSHA"] = catalog["commit"]
        if not measured:
            g.pop("comparison", None)
    for name, record in provenance["artifactFiles"].items():
        check_file(player / name, record, name)
    catalog.update(runId=selection["run"], benchSHA=selection["bench"], siteRevision=selection["site"],
                   spxSHA=provenance["spxSHA"], ixgoSpxSHA=provenance["ixgoSpxSHA"])
    write(player / "catalog.json", catalog)
    if (site / "play").exists():
        raise ValueError("expected a clean player destination")
    shutil.move(str(player), site / "play")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    query = sub.add_parser("select")
    query.add_argument("site")
    query.add_argument("--scheduled", action="store_true")
    for name in ("verify", "install"):
        command = sub.add_parser(name)
        command.add_argument("selection", type=json.loads)
        command.add_argument("build", type=Path)
        if name == "install":
            command.add_argument("player", type=Path)
    args = parser.parse_args()
    if args.action == "select":
        result = select(args.site, args.scheduled)
        if result:
            print(json.dumps(result, separators=(",", ":")))
    elif args.action == "verify":
        verify(args.selection, args.build)
    else:
        install(args.selection, args.build, args.player, ROOT / "public")
