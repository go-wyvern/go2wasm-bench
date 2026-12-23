import base64
import copy
import json
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import patch

from local_results import history, validate_local

ROOT = Path(__file__).resolve().parents[1]
with patch.object(sys, "path", sys.path[:]):
    cli = runpy.run_path(str(ROOT / "scripts/local-chrome.py"))


class LocalChromeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.path = next((ROOT / "data/runner-games").glob("fdd7e08*.json"))
        cls.sha = cls.path.stem
        cls.reference = json.loads(cls.path.read_bytes())

    def setUp(self):
        self.local = copy.deepcopy(self.reference)
        cfg = self.local["runtimeConfig"]
        for key in ("runId", "attempt", "artifactId"):
            cfg.pop(key, None)
        cfg["runner"] = "local-chrome"

    def test_archive_is_complete_and_separate(self):
        with tempfile.TemporaryDirectory() as temp:
            data = Path(temp)
            ids = set(self.reference["provenance"]["ciGames"])
            self.assertEqual(history(data, ids), [])
            for name, report in [("local-games", self.local), ("runner-games", self.reference)]:
                (data / name).mkdir()
                (data / name / self.path.name).write_text(json.dumps(report))
            archive, = history(data, ids)
            self.assertEqual(archive["go2wasm"], self.sha)
            self.assertEqual(archive["runtimeConfig"]["runner"], "local-chrome")
            self.assertEqual({g["id"] for g in archive["games"]}, ids)
            self.assertEqual(history(data, ids | {"unknown"}), [])

    def test_reject_mixed_evidence(self):
        with self.assertRaises(ValueError):
            validate_local(self.reference, self.reference)
        with patch.dict(self.local["hosts"]["go2wasm"], sha256="0" * 64), self.assertRaises(ValueError):
            validate_local(self.local, self.reference)
        game = self.local["games"][0]
        with patch.dict(game, wasmSHA256="1" * 64), self.assertRaises(ValueError):
            validate_local(self.local, self.reference)
        with patch.dict(game["runtime"]["go2wasm"], fpsSamples=[60]), self.assertRaises(ValueError):
            validate_local(self.local, self.reference)
        self.local["games"].pop()
        with self.assertRaises(ValueError):
            validate_local(self.local, self.reference)

    def test_select_explicit_or_latest(self):
        rows = [dict(compiler="deadbee1", time=123, run=2), dict(compiler="deadbee2", time=234, run=1)]
        self.assertEqual(cli["resolve"](rows, None), rows[1])
        self.assertEqual(cli["resolve"](rows, "deadbee1"), rows[0])
        for invalid in ("deadbee", "dead", "abcdef123"):
            with self.assertRaises(ValueError):
                cli["resolve"](rows, invalid)

    def test_remote_duplicate_fails_before_download(self):
        files = f"data/runner-games/{self.path.name}\ndata/local-games/{self.path.name}"
        with patch("subprocess.check_output", side_effect=["abc", files, self.path.read_bytes()]), \
                self.assertRaisesRegex(ValueError, "already has"):
            cli["select"](self.sha[:7])

    def test_create_only_upload(self):
        with patch("subprocess.check_output", return_value=b'{"commit":{"html_url":"test"}}') as gh, \
                patch("builtins.print"):
            cli["upload"](self.sha, self.local)
        args, kwargs = gh.call_args
        self.assertIn("repos/go-wyvern/go2wasm-bench/contents/data/local-games/" + self.path.name, args[0])
        body = json.loads(kwargs["input"])
        self.assertNotIn("sha", body)
        self.assertEqual(body["branch"], "main")
        self.assertEqual(json.loads(base64.b64decode(body["content"])), self.local)

    def test_only_complete_games_become_resumable(self):
        run = cli["run_browsers"]
        with tempfile.TemporaryDirectory() as temp, patch("builtins.print"):
            work = Path(temp)
            (work / "manifest.csv").write_text("id,suite\n9,favorite\n")
            calls = []
            def launch(cmd, **kwargs):
                if cmd[0] == "bash":
                    self.assertEqual(kwargs["env"]["SPX_LOCAL_CHROME"], "1")
                    calls.append(cmd)
                    dest = cmd[2] / "results"
                    dest.mkdir()
                    for name in ("browser", "ixgo", "ixgo-2", "ixgo-3", "go2wasm", "go2wasm-2", "go2wasm-3"):
                        if name == "go2wasm-3" and len(calls) == 1:
                            continue
                        (dest / (name + ".json")).write_text('{"games":[{"id":"9","status":"ok"}]}')
                return type("Result", (), {"returncode": 0})()
            with patch.dict(run.__globals__, ROOT=work), patch("subprocess.run", side_effect=launch):
                with self.assertRaises(FileNotFoundError):
                    run(work, self.sha)
                self.assertFalse(list((work / "parts").iterdir()))
                run(work, self.sha)
                run(work, self.sha)
                self.assertEqual(len(calls), 2)
                self.assertEqual(len(list((work / "parts").iterdir())), 1)
