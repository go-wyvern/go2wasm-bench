"""Local review and paired measurements must both authorize each public game."""
import hashlib
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import check_replay
import publication as pub


class PublicationTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.site = self.root / "public"
        self.api = self.site / "api"
        self.api.mkdir(parents=True)
        self.reviews = self.root / "reviews"
        self.reviews.mkdir()
        self.compiler = "c"*40
        self.host = {"sha256": "d"*64, "bytes": 120}
        self.games, self.builds = [], []
        self.report = dict(go2wasm=self.compiler, runtimeConfig=dict(maxFPS=90, targetFPS=60,
                           runner="github-actions", repetitions=3,
                           runId=42, workload="gameplay-v3", engine=dict(sha256="e"*64)),
                           provenance=dict(architecture="original-spx-host-guest-v1",
                                           benchSHA="b"*40, spxSHA="a"*40, host=self.host),
                           hosts=dict(go2wasm=self.host, ixgo=dict(sha256="f"*64)),
                           games=self.games, browserCompile=dict(protocol="paired-ispx-v1", games=self.builds))
        for k in ("1", "2"):
            self.builds.append(dict(id=k, wasmMs=20, ixgoMs=42, wasmTotalMs=29, ixgoTotalMs=60))
            self.games.append(dict(id=k, wasmBytes=50, goBytes=10, goSHA256="0"*64,
                                   wasmSHA256=hashlib.sha256(k.encode()).hexdigest(),
                                   replay=dict(sha256="1"*64, firstTick=5, frames=11, fixedTimestep=1/60),
                                   runtime=dict(go2wasm=dict(status="ok", fps=55), ixgo=dict(status="ok", fps=55))))
        local = dict(maxFPS=90, goBytes=10, guestBytes=50, wasmFPS=[55]*3, ixgoFPS=[55]*3,
                     compileSamples=[dict(wasmMs=20, wasmPrepareMs=9, wasmTotalMs=29,
                                          ixgoMs=42, ixgoPrepareMs=18, ixgoTotalMs=60)]*3)
        self.review = dict(local=local, identity=pub.identity(self.report, self.games[0]), firstTick=5, lastTick=9,
                           matchingFrames=5, matchingStates=5, fixedHz=60, sameSeed=True,
                           realTimeInputOK=True, noRuntimeErrors=True, stateFields=["position"])

    def render(self):
        pub.write(self.api / "latest.json", dict(sha=self.compiler))
        pub.write(self.api / "games.json", self.report)
        old = dict(self.report, go2wasm="3"*40)
        legacy = dict(old, browserCompile=dict(protocol="paired-workers-v1", games=self.builds))
        old["runtimeConfig"] = dict(old["runtimeConfig"], runner="github-actions")
        pub.write(self.api / "games-history.json", dict(history=[legacy, old, self.report]))
        pub.write(self.api / "sand-water.json", {"id": "2"})
        (self.site / "game-names.js").write_text('export const gameNames = {"1":["one"],"2":["two"]}')
        (self.site / "games.html").write_text("<head></head>")
        pub.stage(self.site, self.reviews)
        self.assertFalse((self.api / "sand-water.json").exists())
        return pub.read(self.api / "games.json")

    def test_local_chrome_is_separate_and_contains_only_public_medians(self):
        local = dict(self.review["local"], compilerTree="b"*40, fpsCompiler="c"*40,
                     chrome="159", platform="darwin", wasmFPS=[59, 61, 60], private="private",
                     compileSamples=[dict(s, xgoMs=x) for s, x in
                                     zip(self.review["local"]["compileSamples"], (3, 2, 8))])
        pub.write(self.reviews / "1.json", dict(self.review, local=local))
        pub.write(self.reviews / "2.json", dict(self.review, local=local, replayMismatch=True))
        self.render()
        rows = pub.read(self.api / "local-chrome.json")["games"]
        self.assertEqual([r["id"] for r in rows], ["1"])
        self.assertEqual((rows[0]["wasmFps"], rows[0]["xgoMs"]), (60, 3))
        self.assertEqual((rows[0]["version"], rows[0]["fpsVersion"]), ("b"*40, "c"*40))
        self.assertTrue(rows[0]["tree"])
        self.assertFalse({"private", "compileSamples", "identity", "wasmFPS"} & rows[0].keys())
        self.assertTrue(all(r["runtimeConfig"]["runner"] == "github-actions"
                            for r in pub.read(self.api / "games-history.json")["history"]))

    def test_strict_timing_and_inclusive_fps_and_bytes(self):
        def check():
            return pub.measured(self.report, self.games[0], self.builds[0])
        self.assertTrue(all(check().values()))
        self.builds[0].update(wasmMs=22)
        self.assertTrue(check()["compile"])
        self.builds[0].update(wasmTotalMs=3000)
        self.assertTrue(check()["compile"])
        self.builds[0].update(wasmTotalMs=50, ixgoTotalMs=110, wasmMs=42)
        self.assertFalse(check()["compile"])
        self.games[0]["runtime"]["ixgo"]["fps"] = 55.01
        self.games[0]["wasmBytes"] = 51
        self.assertFalse(any(check().values()))
        self.games[0]["runtime"]["ixgo"]["fps"] = 50
        self.games[0]["runtime"]["go2wasm"]["fps"] = 54.99
        self.assertFalse(check()["fps"])

    def test_setup_is_diagnostic_and_fps_boundaries(self):
        for cloud in (False, True):
            self.assertTrue(pub.compilation_passed(
                dict(wasmMs=24, ixgoMs=25, wasmTotalMs=5000, ixgoTotalMs=50), cloud=cloud))
            self.assertTrue(pub.fps_passed(58.0001, 80, cloud=cloud))
            self.assertFalse(pub.fps_passed(58, 80, cloud=cloud))
            self.assertFalse(pub.fps_passed(54.9999, 40, cloud=cloud))
        self.assertTrue(pub.fps_passed(58, 58))
        self.assertFalse(pub.fps_passed(58, 58.0001))
        self.assertFalse(pub.compilation_passed(dict(wasmMs=25, ixgoMs=25, wasmTotalMs=90, ixgoTotalMs=50)))

    def test_page_tolerance_is_relative_inclusive_and_does_not_relabel_strict_results(self):
        pub.write(self.reviews / "1.json", self.review)
        build = self.builds[0]
        runtime = self.games[0]["runtime"]
        build.update(wasmTotalMs=330.11, ixgoTotalMs=300.1, wasmMs=33.11, ixgoMs=30.1)
        runtime["ixgo"]["fps"] = 62
        runtime["go2wasm"]["fps"] = 55.8
        ids, counts = pub.select(self.report, self.reviews)
        self.assertEqual(ids, {"1"})
        self.assertEqual(counts["measured"], 1)  # only the unreviewed fixture is strict
        self.assertEqual(counts["withinTolerance"], {"1": ["compile", "fps"]})
        build["wasmTotalMs"] += 1000
        self.assertEqual(pub.select(self.report, self.reviews)[0], {"1"})
        build["wasmMs"] = 33.111
        self.assertFalse(pub.select(self.report, self.reviews)[0])
        build["wasmMs"] = 33.11
        for fps in (55.799, 54.999, 32):
            runtime["go2wasm"]["fps"] = fps
            ids, counts = pub.select(self.report, self.reviews)
            self.assertEqual(ids, {"1"})
            self.assertEqual(counts["belowTarget"], {"1": ["compile", "fps"]})
        for fps in (None, 0, -1, float("inf"), float("nan")):
            runtime["go2wasm"]["fps"] = fps
            self.assertFalse(pub.select(self.report, self.reviews)[0])
        runtime["ixgo"]["fps"] = 60
        runtime["go2wasm"]["fps"] = 55
        self.assertTrue(pub.select(self.report, self.reviews)[0])
        runtime["ixgo"]["status"] = "error"
        self.assertFalse(pub.select(self.report, self.reviews)[0])
        runtime["ixgo"]["status"] = "ok"
        self.report["runtimeConfig"]["runner"] = "local"
        self.assertFalse(pub.select(self.report, self.reviews)[0])

    def test_page_tolerance_never_applies_to_local_measurements_or_other_checks(self):
        path = self.reviews / "1.json"
        self.builds[0].update(wasmTotalMs=310, ixgoTotalMs=300)
        pub.write(path, self.review)
        self.assertEqual(pub.select(self.report, self.reviews)[0], {"1"})
        local = self.review["local"]
        samples = [dict(s, wasmMs=43, wasmPrepareMs=280, wasmTotalMs=323) for s in local["compileSamples"]]
        for change in (dict(compileSamples=samples), dict(ixgoFPS=[56]*3), dict(guestBytes=51)):
            pub.write(path, dict(self.review, local=dict(local, **change)))
            self.assertFalse(pub.select(self.report, self.reviews)[0])
        for change in (dict(matchingFrames=4), dict(noRuntimeErrors=False), dict(monitoringFrom="e"*40)):
            pub.write(path, dict(self.review, **change))
            self.assertFalse(pub.select(self.report, self.reviews)[0])
        pub.write(path, self.review)
        self.games[0]["wasmBytes"] = 51
        self.assertFalse(pub.select(self.report, self.reviews)[0])
        self.games[0]["wasmBytes"] = 50
        self.report["runtimeConfig"]["targetFPS"] = 30
        self.assertFalse(pub.select(self.report, self.reviews)[0])

    def test_replay_mismatch_exposes_only_cloud_diagnostics(self):
        review = dict(self.review, replayMismatch=True, matchingFrames=4,
                      observedFrames=5, observedStates=5)
        pub.write(self.reviews / "1.json", review)
        r = self.render()
        self.assertEqual(r["games"], [])
        self.assertEqual(r["publication"]["replayPending"], [dict(id="1", wasmFPS=55, ixgoFPS=55)])
        self.assertEqual(pub.plan(self.report, self.reviews)["games"], [])
        self.assertFalse(pub.reviewed(self.report, self.games[0], review, published=True))

    def test_missing_review_shows_empty_status_without_binaries(self):
        r = self.render()
        self.assertEqual(r["publication"], dict(total=2, measured=2, published=0, withinTolerance={}, belowTarget={}))
        self.assertEqual(r["games"], [])
        self.assertEqual(r["browserCompile"]["games"], [])
        self.assertEqual(pub.read(self.site / "play/catalog.json")["games"], [])
        self.assertEqual(pub.read(self.api / "games-history.json")["history"], [r])
        self.assertEqual(len(self.games), 2)

    def test_stale_input_incomplete_frames_or_failed_performance_prevent_release(self):
        for bad in [dict(matchingStates=4), dict(matchingFrames=4), dict(firstTick=4),
                    dict(realTimeInputOK=False), dict(sameSeed=False), dict(stateFields=[])]:
            self.assertFalse(pub.reviewed(self.report, self.games[0], dict(self.review, **bad)))
        pub.write(self.reviews / "1.json", self.review)
        self.assertEqual(pub.select(self.report, self.reviews)[0], {"1"})
        self.games[0]["replay"]["sha256"] = "2"*64
        self.assertEqual(pub.select(self.report, self.reviews)[0], set())
        self.games[0]["replay"]["sha256"] = "1"*64
        self.builds[0]["wasmTotalMs"] = 300
        self.assertEqual(pub.select(self.report, self.reviews)[0], {"1"})
        self.builds[0].update(wasmTotalMs=50, ixgoTotalMs=110, wasmMs=46.201)
        self.assertFalse(pub.select(self.report, self.reviews)[0])

    def test_deployed_game_retains_fresh_measurements_when_targets_are_missed(self):
        # Both games are reviewed and appear in the CI archives. Only one shipped.
        pub.write(self.root / "published-games.json", {"1": 104})
        for game, build in zip(self.games, self.builds):
            game["wasmBytes"] = 51
            game["runtime"]["go2wasm"]["fps"] = 38
            build.update(wasmTotalMs=375, wasmMs=55)
            review = dict(self.review, identity=pub.identity(self.report, game),
                          local=dict(self.review["local"], guestBytes=51))
            pub.write(self.reviews / (game["id"] + ".json"), review)
        current = self.render()
        self.assertEqual(current["games"], self.games[:1])
        self.assertEqual(current["browserCompile"]["games"], self.builds[:1])
        self.assertEqual(current["publication"], dict(
            total=2, measured=0, published=1, withinTolerance={},
            belowTarget={"1": ["compile", "size", "fps"]}))
        self.assertNotIn("local", pub.load(self.api / "games.json"))
        self.assertNotIn("reviews", pub.load(self.api / "games-history.json"))

    def test_deployed_game_can_recover_and_never_bypasses_correctness(self):
        pub.write(self.root / "published-games.json", {"1": 104})
        path = self.reviews / "1.json"
        pub.write(path, self.review)
        game = self.games[0]
        self.builds[0].update(ixgoMs=30, ixgoTotalMs=50, wasmTotalMs=900)
        for time, bucket in [(33.001, "belowTarget"), (33, "withinTolerance"), (29, None)]:
            self.builds[0]["wasmMs"] = time
            ids, counts = pub.select(self.report, self.reviews)
            self.assertEqual(ids, {"1"})
            for key in ("belowTarget", "withinTolerance"):
                self.assertEqual(counts[key], {"1": ["compile"]} if bucket == key else {})
        for backend in ("go2wasm", "ixgo"):
            game["runtime"][backend] = dict(status="error")
            self.assertFalse(pub.select(self.report, self.reviews)[0])
            game["runtime"][backend] = dict(status="ok", fps=55)
        for field in ("wasmStatus", "ixgoStatus", "xgoStatus"):
            game[field] = "error"
            self.assertFalse(pub.select(self.report, self.reviews)[0])
            del game[field]
        for bad in [dict(matchingStates=4), dict(matchingFrames=4), dict(noRuntimeErrors=False),
                    dict(realTimeInputOK=False), dict(sameSeed=False), dict(monitoringFrom="a"*40)]:
            pub.write(path, dict(self.review, **bad))
            self.assertFalse(pub.select(self.report, self.reviews)[0])
        pub.write(path, self.review)
        game["replay"]["sha256"] = "2"*64
        self.assertFalse(pub.select(self.report, self.reviews)[0])

    def player_record(self):
        pub.write(self.reviews / "1.json", self.review)
        pub.write(self.root / "published-games.json", {"1": 104})
        self.report["runtimeConfig"]["viewport"] = [480, 360]
        self.report["provenance"].update(ixgoSpxSHA="b"*40, artifactFiles={"native.js": "a"*64})
        self.games[0]["wasmSHA256"] = "9"*64  # changed since local admission
        pub.write(self.root / "verified-player.json", dict(
            compiler=self.compiler, run=105, games=pub.verification_keys(self.report)))

    def test_page_only_changes_reuse_deployed_checks_without_launching_chrome(self):
        self.player_record()
        self.report["go2wasm"] = self.compiler = "4"*40
        self.builds[0]["wasmMs"] = 90
        with patch.object(check_replay, "check", side_effect=AssertionError("unexpected replay")):
            self.assertEqual(pub.plan(self.report, self.reviews), dict(games=[{"id":"1"}], pending=[]))
            result = self.render()
            self.assertEqual(result["publication"]["published"], 1)
            self.assertEqual(result["publication"]["belowTarget"], {"1": ["compile"]})
            pub.stage(self.site, self.reviews, self.root)
        # The same receipt cannot authorize a new game or hide a runtime failure.
        self.assertEqual(pub.verified_games(self.report, self.reviews), {"1"})
        self.games[0]["runtime"]["ixgo"]["status"] = "failed"
        self.assertEqual(pub.plan(self.report, self.reviews)["games"], [])
        self.games[0]["runtime"]["ixgo"]["status"] = "ok"
        pub.write(self.reviews / "1.json", dict(self.review, replayMismatch=True))
        self.assertEqual(pub.plan(self.report, self.reviews)["games"], [])

    def test_changed_inputs_invalidate_deployed_checks(self):
        self.player_record()
        for obj, field in [(self.host, "sha256"), (self.report["hosts"]["ixgo"], "sha256"),
                           (self.report["runtimeConfig"]["engine"], "sha256"),
                           (self.report["runtimeConfig"], "viewport"),
                           (self.report["provenance"]["artifactFiles"], "native.js"),
                           (self.games[0], "goSHA256"), (self.games[0], "wasmSHA256")]:
            with self.subTest(field), patch.dict(obj, {field: "8"*64}):
                self.assertEqual(pub.plan(self.report, self.reviews)["pending"], ["1"])
        self.games[0]["replay"]["sha256"] = "7"*64
        self.assertEqual(pub.plan(self.report, self.reviews)["games"], [])

    def test_changed_binaries_need_a_fresh_paired_replay_only_after_publication(self):
        pub.write(self.reviews / "1.json", self.review)
        self.games[0].update(wasmSHA256="9"*64, wasmBytes=55)
        self.report["hosts"]["go2wasm"]["sha256"] = "3"*64
        recheck = Mock(return_value=False)
        self.assertFalse(pub.select(self.report, self.reviews, recheck=recheck)[0])
        recheck.assert_not_called()
        pub.write(self.root / "published-games.json", {"1": 104})
        self.assertEqual(pub.plan(self.report, self.reviews), dict(games=[{"id":"1"}], pending=["1"]))
        self.assertFalse(pub.select(self.report, self.reviews)[0])
        self.assertFalse(pub.select(self.report, self.reviews, recheck=recheck)[0])
        recheck.assert_called_once_with(self.report, self.games[0])
        recheck.return_value = True
        ids, counts = pub.select(self.report, self.reviews, recheck=recheck)
        self.assertEqual(ids, {"1"})
        self.assertEqual(counts["belowTarget"], {"1": ["size"]})
        self.games[0]["replay"]["sha256"] = "4"*64
        self.assertFalse(pub.select(self.report, self.reviews, recheck=recheck)[0])

    def test_fixed_replay_checks_complete_frames_states_and_binaries(self):
        game = self.games[0]
        results = {}
        for key in ("ixgo", "go2wasm"):
            fixed = dict(clock=key, updates=11, audio=dict(started=1, ended=1, active=0),
                         frames=[[t, "a"*64, True] for t in range(5,10)],
                         states=[[t, "b"*64] for t in range(5,10)])
            row = dict(id="1", status="ok", input=game["replay"], guestSHA256=game["wasmSHA256"], fixed=fixed)
            results[key] = dict(protocol="spx-fixed-correctness-v1", games=[row], engineSHA256="e"*64,
                                ispxSHA256=self.report["hosts"][key]["sha256"])
        self.assertTrue(check_replay.matches(self.report, game, results))
        fixed["audio"] = dict(started=1, ended=0, active=1)
        self.assertFalse(check_replay.matches(self.report, game, results))
        fixed["audio"] = dict(started=1, ended=1, active=0)
        for field in ("frames", "states"):
            series = fixed[field]
            original = series[1][1]
            series[1][1] = "c"*64
            self.assertFalse(check_replay.matches(self.report, game, results))
            series[1][1] = original
            last = series.pop()
            with self.assertRaises(ValueError):
                check_replay.matches(self.report, game, results)
            series.append(last)
        row["guestSHA256"] = "0"*64
        with self.assertRaises(ValueError):
            check_replay.matches(self.report, game, results)

    def test_invalid_deployment_record_cannot_unlock_a_game(self):
        for bad in (None, {}, {"1": -1}, {"x": 42}):
            pub.write(self.root / "published-games.json", bad)
            if bad == {}:
                self.assertFalse(pub.select(self.report, self.reviews)[0])
            else:
                with self.assertRaises(ValueError):
                    pub.select(self.report, self.reviews)

    def test_incremental_release_filters_history_catalog_lab_and_assets(self):
        pub.write(self.reviews / "1.json", self.review)
        r = self.render()
        self.assertEqual(r["publication"]["published"], 1)
        history = pub.read(self.api / "games-history.json")["history"]
        self.assertEqual(len(history), 2)
        for row in history:
            self.assertEqual(row["games"], self.games[:1])
            self.assertEqual(row["browserCompile"]["games"], self.builds[:1])
        self.assertNotIn("two", pub.load(self.site / "game-names.js"))
        src = self.root / "release"
        (src / "games").mkdir(parents=True)
        (src / "lab").mkdir()
        (src / "lab/index.js").write_text('const favoriteIDs = ["1", "2"]\n')
        (src / "ispx-lite.wasm").write_bytes(b"legacy")
        pub.write(src / "catalog.json", dict(commit=self.compiler, runId=42, runtime={"ispx.wasm":self.host},
                  games=[dict(g, compilerSHA=self.compiler) for g in self.games]))
        for k in ("1", "2"):
            for ext in (".json", ".zip", ".wasm"):
                (src / "games" / (k + ext)).write_text(k)
        pub.install(self.site, src)
        dest = self.site / "play"
        self.assertEqual(sorted(p.name for p in (dest / "games").iterdir()), ["1.json", "1.wasm", "1.zip"])
        self.assertFalse((dest / "ispx-lite.wasm").exists())
        self.assertEqual(pub.load(dest / "lab/index.js").strip(), 'const favoriteIDs = ["1"]')
        self.assertEqual([g["id"] for g in pub.read(dest / "catalog.json")["games"]], ["1"])
        pub.write(self.reviews / "2.json", dict(self.review, identity=pub.identity(self.report, self.games[1])))
        self.assertEqual(pub.select(self.report, self.reviews)[0], {"1", "2"})
