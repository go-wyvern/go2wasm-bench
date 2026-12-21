"""Attach timings or a standard library audit to a previously archived compiler."""
import argparse
import json
import math
from pathlib import Path
import re
import statistics

from summary import measure_stdlib, read_csv, summarize

REPORTS = Path(__file__).resolve().parents[1] / "reports"
SECTIONS = ("runNs", "examplesNs", "packagesMs")


def verified(folder, sha):
    report = summarize(folder, sha)
    downloaded = json.loads((folder / "summary.json").read_text())
    if downloaded.get("benchSHA") is not None:
        if not re.fullmatch("[0-9a-f]{40}", downloaded["benchSHA"]):
            raise ValueError("invalid bench SHA in summary")
        # The bench revision comes from the checkout and cannot be derived from the CSVs.
        report["benchSHA"] = downloaded["benchSHA"]
    if report != downloaded:
        raise ValueError(f"{sha} does not match the raw reports")
    return report


def package_key(item):
    return (item["name"], item["module"], item["package"], item["version"], item["bytes"])


def passing(folder, report):
    """Join by stable identity and uncompressed Wasm bytes, never by CSV order."""
    result = {key: {} for key in SECTIONS}
    for name, key in (("testdir.csv", "runNs"), ("examples.csv", "examplesNs")):
        for row in read_csv(folder / name):
            if row["result"] != "PASS" or row.get("recipe", "run") != "run":
                continue
            ident = (row["file"],) if key == "runNs" else (row["package"], row["example"])
            result[key][(*ident, int(row["wasm_bytes"]))] = int(row.get("run_ns", 0))
    for item in report["packages"]["items"]:
        if item["result"] == "pass":
            result["packagesMs"][package_key(item)] = item.get("runMs")
    return result


def valid_run_id(value):
    return type(value) is int and 0 < value < 2**53


def validate(data, sha, original):
    if (not isinstance(data, dict) or set(data) != {"sha", "replayId", *SECTIONS} or
            data["sha"] != sha or not all(isinstance(data[k], list) for k in SECTIONS) or
            not valid_run_id(data["replayId"])):
        raise ValueError("invalid replay metadata")
    matched = {key: {} for key in SECTIONS}
    for key in SECTIONS:
        for row in data[key]:
            if not isinstance(row, list) or len(row) < 3:
                raise ValueError(f"invalid {key} entry")
            ident, value = tuple(row[:-1]), row[-1]
            if (type(ident[-1]) is not int or ident[-1] < 8 or
                    not all(isinstance(s, str) and s for s in ident[:-1]) or
                    ident not in original[key] or ident in matched[key]):
                raise ValueError(f"unknown or duplicate {key} identity or size")
            if key == "packagesMs":
                if type(value) not in (int, float) or not math.isfinite(value) or value <= 0:
                    raise ValueError("invalid package timing")
            elif type(value) is not int or not 0 < value < 2**63:
                raise ValueError("invalid run timing")
            matched[key][ident] = value
    if not any(matched.values()):
        raise ValueError("no matching timings")
    return matched


def check_platform(folder):
    # The manual Benchmark workflow uses the same Linux runners as CI.
    if json.loads((folder / "run.json").read_text()).get("platform") != "linux/amd64":
        raise ValueError("replays require a linux/amd64 baseline")


def archive(artifact, run_id, *, audit=False):
    meta = json.loads((artifact / ("audit.json" if audit else "summary.json")).read_text())
    if not isinstance(meta, dict) or (audit and set(meta) != {"sha"}) or not valid_run_id(run_id):
        raise ValueError("invalid replay metadata")
    sha = meta.get("sha")
    if not isinstance(sha, str) or not re.fullmatch("[a-f0-9]{40}", sha):
        raise ValueError("expected a full compiler SHA")
    folder = REPORTS / sha
    if not (folder / "run.json").is_file():
        raise ValueError(f"no archived report for {sha}")
    check_platform(folder)
    baseline = verified(folder, sha)
    if audit:
        csv = artifact / "stdlib.csv"
        result = measure_stdlib(csv)
        dest = folder / "audit"
        dest.mkdir(exist_ok=True)
        (dest / "stdlib.csv").write_bytes(csv.read_bytes())
        (dest / "run.json").write_text(json.dumps(dict(sha=sha, replayId=run_id)) + "\n")
        return dict(stdlib=result["total"], passed=result["passed"])
    report = verified(artifact, sha)
    if any("medianRunMs" not in report[k] for k in ("run", "examples")):
        raise ValueError("a timed benchmark artifact is required")
    original = passing(folder, baseline)
    data = dict(sha=sha, replayId=run_id)
    for key, samples in passing(artifact, report).items():
        data[key] = [[*ident, value] for ident, value in samples.items() if ident in original[key]]
    validate(data, sha, original)
    # Keep the CI artifact and its original summary untouched.
    (folder / "timings.json").write_text(json.dumps(data, separators=(",", ":")) + "\n")
    return {key: len(data[key]) for key in SECTIONS}


def history_entry(folder):
    """Validate archives and add missing measurements to the public view."""
    result = verified(folder, folder.name)
    audit = folder / "audit"
    if audit.exists() and "stdlib" not in result:
        check_platform(folder)
        meta = json.loads((audit / "run.json").read_text())
        if (not isinstance(meta, dict) or set(meta) != {"sha", "replayId"} or
                meta["sha"] != folder.name or not valid_run_id(meta["replayId"])):
            raise ValueError("invalid audit metadata")
        result["stdlib"] = dict(measure_stdlib(audit / "stdlib.csv"), replayId=meta["replayId"])
    file = folder / "timings.json"
    if not file.exists():
        return result
    check_platform(folder)
    data = json.loads(file.read_text())
    matched = validate(data, folder.name, passing(folder, result))
    for name in ("run", "examples"):
        section = result[name]
        if "medianRunMs" in section:
            continue
        values = matched[name + "Ns"].values()
        section["timed"] = len(values)
        if values:
            section["medianRunMs"] = statistics.median(values) / 1_000_000
        result["replayId"] = data["replayId"]
    for item in result["packages"]["items"]:
        if item["result"] == "pass" and "runMs" not in item:
            value = matched["packagesMs"].get(package_key(item))
            if value is not None:
                item["runMs"] = value
                result["replayId"] = data["replayId"]
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--audit", action="store_true", help="archive an audit-only artifact")
    parser.add_argument("artifact", type=Path, help="directory containing downloaded metadata and raw results")
    parser.add_argument("run_id", type=int, help="go2wasm-bench Actions run ID")
    args = parser.parse_args()
    print(archive(args.artifact, args.run_id, audit=args.audit))
