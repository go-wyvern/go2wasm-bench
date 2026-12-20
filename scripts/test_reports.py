"""Offline invariants for the reports published by Page."""
import io
import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import collect
from summary import summarize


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
