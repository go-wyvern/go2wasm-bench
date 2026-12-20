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
from summary import measure, summarize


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
        ref = collect.ROOT / "10c1d44c69c889edbc5c702f996749a15de4f5de"
        expected = json.loads((ref / "summary.json").read_text())
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            for name in ("testdir.csv", "examples.csv"):
                with (ref / name).open(newline="") as stream:
                    rows = list(csv.DictReader(stream))
                with (folder / name).open("w", newline="") as stream:
                    writer = csv.DictWriter(stream, fieldnames=list(rows[0]) + ["run_ns"])
                    writer.writeheader()
                    for row in rows:
                        if row["result"] == "PASS" and row.get("recipe", "run") == "run":
                            row["run_ns"] = "1234567"
                        writer.writerow(row)
            packages = folder / "packages.json"
            items = expected["packages"]["items"]
            for item in items:
                if item["result"] == "pass":
                    item["runMs"] = 0.125
            expected["run"]["medianRunMs"] = expected["examples"]["medianRunMs"] = 1.234567
            packages.write_text(json.dumps(items))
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
