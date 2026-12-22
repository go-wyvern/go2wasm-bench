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
            local=dict(compileSamples=[dict(wasmMs=n, wasmPrepareMs=9, wasmTotalMs=n+9,
                                            ixgoMs=100, ixgoPrepareMs=40, ixgoTotalMs=140)
                                       for n in (61, 59, 60)],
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

    def test_medians_and_strict_limits(self):
        samples = self.evidence["local"]["compileSamples"]
        for sample, setup, ms in zip(samples, (285, 5, 240), (8, 80, 65)):
            sample.update(wasmMs=ms, wasmPrepareMs=setup, wasmTotalMs=ms+setup)
        self.admit("9")
        # median(293,85,305) is under 300. The sum of the two medians is 305.
        self.assertEqual(self.select()[0], ["9"])
        for ms, setup, ixgo, ixsetup in ((60, 240, 100, 40), (60, 9, 60, 100)):
            for s in samples:
                s.update(wasmMs=ms, wasmPrepareMs=setup, wasmTotalMs=ms+setup,
                         ixgoMs=ixgo, ixgoPrepareMs=ixsetup, ixgoTotalMs=ixgo+ixsetup)
            self.admit("9")
            with self.assertRaises(ValueError):
                self.select()
        for s in samples:
            s.update(wasmMs=40, wasmTotalMs=41)  # inconsistent with setup
        self.admit("9")
        with self.assertRaises(ValueError):
            self.select()

    def test_fast_game_retains_paired_samples(self):
        self.evidence["local"].update(wasmFPS=[57, 58.001, 60], ixgoFPS=[70]*3)
        self.admit("9")
        self.assertEqual(self.select()[0], ["9"])
        for data in ([57, 58, 60], [60], [0, 60, 60]):
            self.evidence["local"]["wasmFPS"] = data
            self.admit("9")
            with self.assertRaises(ValueError):
                self.select()

    def test_below_target_can_match_or_beat_reference(self):
        self.evidence["local"].update(wasmFPS=[39, 40, 41], ixgoFPS=[38, 39, 40])
        self.admit("9")
        self.assertEqual(self.select()[0], ["9"])
        self.evidence["local"]["ixgoFPS"] = [40] * 3
        self.admit("9")
        self.assertEqual(self.select()[0], ["9"])

    def test_replay_mismatch_can_only_be_monitored(self):
        entry = dict(self.evidence, replayMismatch=True, observedFrames=11, observedStates=11,
                     matchingFrames=9, matchingStates=10)
        self.admit("9", evidence=entry)
        self.assertEqual(self.select()[0], ["9"])
        staged = self.reviews.parent / "games.json"
        staged.write_text('{"games":[{"id":"9"}]}')
        with self.assertRaises(ValueError):
            self.select(published=staged)
        for change in (dict(observedFrames=10), dict(matchingFrames=-1), dict(noRuntimeErrors=False),
                       dict(matchingFrames=11, matchingStates=11)):
            self.admit("9", evidence=dict(entry, **change))
            with self.assertRaises(ValueError):
                self.select()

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

    def test_existing_release_can_renew_correctness_below_performance_goals(self):
        (self.reviews.parent / "published-games.json").write_text('{"9":104}')
        self.evidence["local"].update(guestBytes=60, wasmFPS=[40]*3)
        self.admit("9")
        self.assertEqual(self.select()[0], ["9"])
        self.admit("4")
        with self.assertRaises(ValueError):
            self.select()
        self.admit("4", evidence=dict(self.evidence, matchingFrames=0))
        staged = self.reviews.parent / "games.json"
        staged.write_text('{"games":[{"id":"9"}]}')
        self.assertEqual(self.select(published=staged)[0], ["9"])
        self.admit("9", evidence=dict(self.evidence, noRuntimeErrors=False))
        with self.assertRaises(ValueError):
            self.select(published=staged)

    def test_monitoring_is_bound_to_an_archived_ci_review_and_never_published(self):
        from publication import reviewed
        entry = ci.read(ci.REVIEWS / "376411458.json")
        sha = "24d2946d11fb28e4b235d5cb8e2c9ae297185934"
        report = ci.read(ci.ROOT / "data/runner-games" / (sha + ".json"))
        game, = report["games"]
        key = game["id"]
        evidence = dict(entry, identity=ci.fingerprint(report, game), monitoringFrom=sha)
        self.assertTrue(ci.previously_admitted(evidence, key))
        self.assertFalse(reviewed(report, game, evidence))
        self.assertFalse(ci.previously_admitted(evidence, "9"))
        evidence["identity"]["guest"] = "b" * 64
        self.assertFalse(ci.previously_admitted(evidence, key))
        self.assertFalse(ci.previously_admitted(dict(evidence, monitoringFrom="../foo"), key))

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
