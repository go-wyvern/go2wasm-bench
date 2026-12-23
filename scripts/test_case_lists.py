import json
from pathlib import Path
import runpy
import unittest

ROOT = Path(__file__).resolve().parents[1]
cases = runpy.run_path(str(ROOT / "scripts/site.py"))["case_lists"]


class CaseListTests(unittest.TestCase):
    def test_match_real_csv_with_exclusions(self):
        folder = ROOT / "reports/fdd7e082ebb881773c5c0a5942ac4bb270090607"
        summary = json.loads((folder / "summary.json").read_bytes())
        result = cases(folder, summary)
        self.assertEqual(result["sha"], folder.name)
        self.assertEqual([len(result[k]) for k in ("run", "compile", "examples")], [1006, 481, 672])
        self.assertTrue(all("runMs" not in r for r in result["compile"]))
        self.assertTrue(any(r["result"] == "BUILD" and "runMs" not in r for r in result["run"]))
        self.assertTrue(any(r["name"].startswith("bufio.Example") and r.get("runMs") for r in result["examples"]))
        summary["run"]["passed"] -= 1
        with self.assertRaisesRegex(ValueError, "summary"):
            cases(folder, summary)
