"""Offline invariants for the reports published by Page."""
import csv
import io
import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import collect
import replay
from summary import measure, summarize


LEGACY = collect.ROOT / "10c1d44c69c889edbc5c702f996749a15de4f5de"


def timed_copy(folder, *, change_inputs=False):
    """Generate timed data locally. No archive in the repository is mutated."""
    for name in ("testdir.csv", "examples.csv"):
        with (LEGACY / name).open(newline="") as stream:
            rows = list(csv.DictReader(stream))
        fields = list(rows[0]) + ["run_ns"]
        passed = [r for r in rows if r["result"] == "PASS" and r.get("recipe", "run") == "run"]
        for row in passed:
            row["run_ns"] = "1234567"
        if change_inputs:
            passed[0].update(result="TRAP", run_ns="")
            passed[1].update(wasm_bytes="8", run_ns="99999999")
        with (folder / name).open("w", newline="") as stream:
            writer = csv.DictWriter(stream, fieldnames=fields)
            writer.writeheader()
            writer.writerows(reversed(rows))
    items = json.loads((LEGACY / "packages.json").read_text())
    for item in items:
        if item["result"] == "pass":
            item["runMs"] = 0.125
    if change_inputs:
        items[0]["version"] = "v0.0.1"
        items[1]["module"] += "/v2"
        items[2]["package"] += "/other"
        items[3]["bytes"] += 1
    (folder / "packages.json").write_text(json.dumps(items))
    (folder / "summary.json").write_text(json.dumps(summarize(folder, LEGACY.name)))


class Reports(unittest.TestCase):
    def test_exclusions_cannot_hide_a_regression(self):
        ref = next(p for p in collect.ROOT.iterdir() if (p / "summary.json").exists())
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work) / ref.name
            shutil.copytree(ref, folder)
            expected = json.loads((ref / "summary.json").read_text())
            self.assertEqual(summarize(folder, ref.name), expected)
            csv = folder / "testdir.csv"
            original = csv.read_text()
            for result in ("BUILD", "NO_PLAY", "unknown"):
                with self.subTest(result=result):
                    csv.write_text(original.replace(",PASS,", f",{result},", 1))
                    with self.assertRaises(ValueError):
                        summarize(folder, ref.name)

    def test_only_successful_runs_have_timings(self):
        row = dict(recipe="run", result="PASS", wasm_bytes="42", run_ns="1250000")
        other = dict(row, run_ns="2500000")
        failed = dict(row, result="TIMEOUT", run_ns="")
        self.assertEqual(measure([row, other, failed])["medianRunMs"], 1.875)
        self.assertEqual(measure([row], examples=True)["medianRunMs"], 1.25)
        compiled = dict(row, recipe="compile", run_ns="")
        self.assertNotIn("medianRunMs", measure([compiled]))
        for raw in (None, "", "0", "-5", "1.5", "1e3", " 5"):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                measure([dict(row, run_ns=raw)])
        for invalid in (dict(row, recipe="compile"), dict(row, result="TRAP"),
                        dict(row, result="BUILD"), dict(failed, run_ns=None)):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                measure([row, invalid])

    def test_timed_report_and_legacy_archives(self):
        ref = LEGACY
        expected = json.loads((ref / "summary.json").read_text())
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            timed_copy(folder)
            packages = folder / "packages.json"
            items = expected["packages"]["items"]
            for item in items:
                if item["result"] == "pass":
                    item["runMs"] = 0.125
            expected["run"]["medianRunMs"] = expected["examples"]["medianRunMs"] = 1.234567
            self.assertEqual(summarize(folder, ref.name), expected)
            first = next(item for item in items if item["result"] == "pass")
            for ms in (True, "1", 0, -2, float("inf"), float("nan"), None):
                with self.subTest(ms=ms), self.assertRaises(ValueError):
                    first["runMs"] = ms
                    packages.write_text(json.dumps(items))
                    summarize(folder, ref.name)
            first.pop("runMs")
            packages.write_text(json.dumps(items))
            with self.assertRaises(ValueError):
                summarize(folder, ref.name)

    def test_replay_joins_only_identical_passes_without_editing_the_original(self):
        with tempfile.TemporaryDirectory() as work, patch.object(replay, "REPORTS", Path(work)):
            root = Path(work)
            folder = root / LEGACY.name
            timed_copy(root, change_inputs=True)
            with self.assertRaises(ValueError):
                replay.archive(root, 7)  # The SHA has no original yet.
            shutil.copytree(LEGACY, folder)
            with self.assertRaisesRegex(ValueError, "linux/amd64"):
                replay.archive(root, 7)
            (folder / "run.json").write_text(json.dumps({"platform": "linux/amd64"}))
            original = {f: f.read_bytes() for f in folder.iterdir() if f.name != "timings.json"}
            self.assertEqual(replay.archive(root, 7), dict(runNs=944, examplesNs=582, packagesMs=3))
            result = replay.history_entry(folder)
            self.assertEqual(result["replayId"], 7)
            self.assertEqual(result["run"]["timed"], 944)
            self.assertEqual(result["run"]["passed"], 946)
            self.assertEqual(result["examples"]["timed"], 582)
            self.assertEqual(result["examples"]["medianRunMs"], 1.234567)
            self.assertNotIn("medianRunMs", result["compile"])
            self.assertEqual([p.get("runMs") for p in result["packages"]["items"]],
                             [None] * 4 + [0.125] * 3)
            self.assertEqual({f: f.read_bytes() for f in original}, original)
            (root / "summary.json").write_text(json.dumps({"sha": LEGACY.name}))
            with self.assertRaises(ValueError):
                replay.archive(root, 8)

    def test_replay_is_revalidated_and_native_measurements_win(self):
        with tempfile.TemporaryDirectory() as work, patch.object(replay, "REPORTS", Path(work)):
            root = Path(work)
            folder = root / LEGACY.name
            shutil.copytree(LEGACY, folder)
            (folder / "run.json").write_text(json.dumps({"platform": "linux/amd64"}))
            timed_copy(root)
            replay.archive(root, 7)
            timings = folder / "timings.json"
            data = json.loads(timings.read_text())
            for change in (dict(sha="a"*40), dict(replayId=False), dict(runNs=[["235.go", 8, 10]]),
                           dict(examplesNs=data["examplesNs"][:1]*2),
                           dict(packagesMs=[[*data["packagesMs"][0][:-1], -1]])):
                timings.write_text(json.dumps({**data, **change}))
                with self.assertRaises(ValueError):
                    replay.history_entry(folder)
            timed_copy(folder)
            data["runNs"][0][-1] = 100
            data["packagesMs"][0][-1] = 900
            timings.write_text(json.dumps(data))
            self.assertEqual(replay.history_entry(folder), summarize(folder, LEGACY.name))

    def test_coverage_counts_each_statement_once(self):
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as z:
            z.writestr("coverage.out", "mode: set\na.go:1.1,2.1 4 1\na.go:1.1,2.1 4 0\n"
                       "b.go:3.1,3.2 2 0\nc.go:1.1,1.2 1 0\nc.go:1.1,1.2 1 1\n")
        with patch.object(collect, "api", return_value=data.getvalue()):
            self.assertEqual(collect.coverage({"id": 5}), {"covered": 5, "total": 7})

    def test_completed_runs_read_another_page(self):
        pages = [{"workflow_runs": list(range(100))}, {"workflow_runs": [100]}]
        with patch.object(collect, "api", side_effect=pages) as api:
            self.assertEqual(list(collect.completed_runs()), list(range(101)))
            self.assertTrue(api.call_args.args[0].endswith("&page=2"))

    def test_only_new_trusted_reports_replace_a_local_baseline(self):
        sha = "a" * 40
        run = dict(id=7, run_attempt=1, event="push", head_sha=sha, head_branch="main",
                   head_repository={"full_name": collect.REPO}, conclusion="success")
        artifact = {"name": f"benchmark-{sha}", "expired": False}
        candidates = [dict(run, event="pull_request"), dict(run, head_branch="topic"),
                      dict(run, head_repository=None), dict(run, conclusion="cancelled"), run]
        with tempfile.TemporaryDirectory() as work, patch.object(collect, "ROOT", Path(work)), \
                patch.object(collect, "completed_runs", return_value=candidates), \
                patch.object(collect, "api", return_value={"artifacts": [artifact]}), \
                patch.object(collect, "mirror") as mirror:
            path = Path(work) / sha / "run.json"
            path.parent.mkdir()
            path.write_text(json.dumps({"id": None, "attempt": 1}))
            collect.main()
            mirror.assert_called_once_with(run, artifact, None)
            path.write_text(json.dumps({"id": 7, "attempt": 2}))
            collect.main()
            self.assertEqual(mirror.call_count, 1)
