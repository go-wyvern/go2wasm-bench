"""The locally verified set controls restore, build, shards and Pages."""
import copy
import json
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch

import spx_collect

import ci_games as ci


class ReviewedGamesTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.reviews = Path(tmp.name) / "reviews"
        self.reviews.mkdir()
        self.manifest = Path(tmp.name) / "manifest.csv"
        self.manifest.write_text("id,suite\n9,favorite\n4,favorite\n5,favorite\n7,favorite\n")
        self.evidence = dict(
            identity=dict.fromkeys(("go", "guest", "engine", "replay", "host", "ixgo"), "a"*64),
            fixedHz=60, sameSeed=True, firstTick=10, lastTick=20, matchingFrames=11, matchingStates=11,
            stateFields=["position"], noRuntimeErrors=True, realTimeInputOK=True,
            local=dict(compileSamples=[dict(wasmMs=n, ixgoMs=100) for n in (51, 48, 49)],
                       maxFPS=90, wasmFPS=[54, 56, 55], ixgoFPS=[55]*3, guestBytes=50, goBytes=10))

    def admit(self, key, part="02", evidence=None):
        entry = copy.deepcopy(evidence or self.evidence)
        entry["identity"]["id"] = key
        entry["part"] = part
        (self.reviews / (key + ".json")).write_text(json.dumps(entry))

    def select(self, **kw):
        rows, parts = ci.selection(reviews=self.reviews, manifest=self.manifest, **kw)
        return [r["id"] for r in rows], parts

    def test_only_reviewed_in_corpus_order_and_nonempty_shards(self):
        with self.assertRaises(ValueError):
            self.select()
        self.admit("4")
        self.admit("9")
        self.admit("7", "03")
        self.assertEqual(self.select(), (["9", "4", "7"], ["02", "03"]))
        self.assertEqual(self.select(part="02"), (["9", "4"], ["02"]))
        with self.assertRaises(ValueError):
            self.select(part="01")
        staged = self.reviews.parent / "games.json"
        staged.write_text(json.dumps({"games": [{"id": "7"}]}))
        self.assertEqual(self.select(published=staged), (["7"], ["03"]))
        staged.write_text(json.dumps({"games": [{"id": "5"}]}))
        with self.assertRaises(ValueError):
            self.select(published=staged)

    def test_missing_or_failing_local_checks_cannot_expand_coverage(self):
        for field, value in (("compileSamples", [dict(wasmMs=50, ixgoMs=100)]*3),
                             ("wasmFPS", [54]*3), ("ixgoFPS", [56]*3), ("maxFPS", 60),
                             ("guestBytes", 51), ("wasmFPS", [60])):
            example = copy.deepcopy(self.evidence)
            example["local"][field] = value
            self.admit("9", evidence=example)
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.select()
        self.admit("9", evidence=dict(self.evidence, matchingFrames=10))
        with self.assertRaises(ValueError):
            self.select()
        self.admit("9", "00")
        with self.assertRaises(ValueError):
            self.select()
        self.admit("9")
        self.admit("1")
        with self.assertRaises(ValueError):
            self.select()

    def test_archive_expects_only_the_pinned_replays(self):
        validate = runpy.run_path(str(Path(__file__).with_name("site.py")))["validate_games"]
        sha = "e3b2f9ef95d1dfa294aa980d6ae7adb24723bb4b"
        report = ci.read(ci.ROOT / "data/runner-games" / (sha + ".json"))
        for group in (report, report["browserCompile"]):
            group["games"] = [g for g in group["games"] if g["id"] == "376411458"]
        report["provenance"]["ciGames"] = ["376411458"]
        config = report["runtimeConfig"]
        run = dict(id=config["runId"], run_attempt=config["attempt"], head_sha=sha)
        root = self.reviews.parent
        (root / "games").symlink_to(ci.ROOT / "games")
        with patch.object(spx_collect, "download", return_value=report), patch.object(
                spx_collect, "commit_time", return_value=report["compilerCommitTime"]):
            spx_collect.mirror(root, sha, run, {"id": 101}, validate)
        saved = ci.read(root / "data/runner-games" / (sha + ".json"))
        self.assertEqual([g["id"] for g in saved["games"]], ["376411458"])
        self.assertEqual(saved["runtimeConfig"]["artifactId"], 101)

    def test_history_keeps_the_exact_set_from_each_build(self):
        validate = runpy.run_path(str(Path(__file__).with_name("site.py")))["validate_games"]
        sha = "e3b2f9ef95d1dfa294aa980d6ae7adb24723bb4b"
        report = ci.read(ci.ROOT / "data/runner-games" / (sha + ".json"))
        validate(report, sha, runner=True)
        report["games"] = report["games"][:2]
        report["browserCompile"]["games"] = report["browserCompile"]["games"][:2]
        with self.assertRaises(ValueError):
            validate(report, sha, runner=True)
        ids = [g["id"] for g in report["games"]]
        report["provenance"]["ciGames"] = ids
        validate(report, sha, runner=True)
        for wrong in ([], ids[:1], ids[::-1], ids + ["000"], ids + ids):
            report["provenance"]["ciGames"] = wrong
            with self.assertRaises(ValueError):
                validate(report, sha, runner=True)
