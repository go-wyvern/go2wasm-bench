import json
from pathlib import Path
import runpy
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
site = runpy.run_path(str(ROOT / "scripts/site.py"))
cases = site["case_lists"]


class CaseListTests(unittest.TestCase):
    def test_match_real_csv_with_exclusions(self):
        folder = ROOT / "reports/fdd7e082ebb881773c5c0a5942ac4bb270090607"
        summary = json.loads((folder / "summary.json").read_bytes())
        result = cases(folder, summary)
        self.assertEqual(result["sha"], folder.name)
        for row in result["run"] + result["compile"]:
            self.assertEqual(row["source"], "test/" + row["name"])
        for row in result["examples"]:
            self.assertTrue(row["source"].startswith("src/" + row["name"].split(".Example")[0] + "/"))
            self.assertRegex(row["source"], r"_test\.go#L[1-9][0-9]*$")
        self.assertEqual(result["examples"][0]["source"], "src/bufio/example_test.go#L75")
        self.assertEqual([len(result[k]) for k in ("run", "compile", "examples")], [1006, 481, 672])
        self.assertTrue(all("runMs" not in r for r in result["compile"]))
        self.assertTrue(any(r["result"] == "BUILD" and "runMs" not in r for r in result["run"]))
        self.assertTrue(any(r["name"].startswith("bufio.Example") and r.get("runMs") for r in result["examples"]))
        summary["run"]["passed"] -= 1
        with self.assertRaisesRegex(ValueError, "summary"):
            cases(folder, summary)

    def test_overview_and_games_version_shared_assets(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "output"
            source = Path(tmp) / "source"
            source.mkdir()
            for page in ("index.html", "games.html"):
                (source / page).write_text((ROOT / "site" / page).read_text())
            (source / "trends.js").write_text("a")
            site["copy_site"](source, output)
            before = (output / "index.html").read_text()
            for page in ("index.html", "games.html"):
                html = (output / page).read_text()
                self.assertIn('bench.js?v=', html)
                self.assertIn('bench.css?v=', html)
            (source / "trends.js").write_text("b")
            site["copy_site"](source, output)
            self.assertNotEqual(before, (output / "index.html").read_text())
