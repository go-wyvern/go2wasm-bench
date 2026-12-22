"""Local review and paired measurements must both authorize each public game."""
import hashlib
from pathlib import Path
import tempfile
import unittest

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

    def test_strict_timing_and_inclusive_fps_and_bytes(self):
        def check():
            return pub.measured(self.report, self.games[0], self.builds[0])
        self.assertTrue(all(check().values()))
        self.builds[0].update(wasmMs=22)
        self.assertTrue(check()["compile"])
        self.builds[0].update(wasmTotalMs=30)
        self.assertFalse(check()["compile"])
        self.builds[0].update(wasmTotalMs=50, ixgoTotalMs=110, wasmMs=42)
        self.assertFalse(check()["compile"])
        self.games[0]["runtime"]["ixgo"]["fps"] = 55.01
        self.games[0]["wasmBytes"] = 51
        self.assertFalse(any(check().values()))
        self.games[0]["runtime"]["ixgo"]["fps"] = 50
        self.games[0]["runtime"]["go2wasm"]["fps"] = 54.99
        self.assertFalse(check()["fps"])

    def test_page_tolerance_is_relative_inclusive_and_does_not_relabel_strict_results(self):
        pub.write(self.reviews / "1.json", self.review)
        build = self.builds[0]
        runtime = self.games[0]["runtime"]
        build.update(wasmTotalMs=55.055, ixgoTotalMs=100.1, wasmMs=33.11, ixgoMs=30.1)
        runtime["ixgo"]["fps"] = 70
        runtime["go2wasm"]["fps"] = 63
        ids, counts = pub.select(self.report, self.reviews)
        self.assertEqual(ids, {"1"})
        self.assertEqual(counts["measured"], 1)  # only the unreviewed fixture is strict
        self.assertEqual(counts["withinTolerance"], {"1": ["total", "compile", "fps"]})
        for k in ("wasmTotalMs", "wasmMs"):
            value = build[k]
            build[k] = value + .001
            self.assertFalse(pub.select(self.report, self.reviews)[0])
            build[k] = value
        runtime["go2wasm"]["fps"] = 62.999
        self.assertFalse(pub.select(self.report, self.reviews)[0])
        runtime["ixgo"]["fps"] = 60
        runtime["go2wasm"]["fps"] = 54.999
        self.assertFalse(pub.select(self.report, self.reviews)[0])
        runtime["go2wasm"]["fps"] = 55
        self.assertTrue(pub.select(self.report, self.reviews)[0])
        runtime["ixgo"]["status"] = "error"
        self.assertFalse(pub.select(self.report, self.reviews)[0])
        runtime["ixgo"]["status"] = "ok"
        self.report["runtimeConfig"]["runner"] = "local"
        self.assertFalse(pub.select(self.report, self.reviews)[0])

    def test_page_tolerance_never_applies_to_local_measurements_or_other_checks(self):
        path = self.reviews / "1.json"
        self.builds[0]["wasmTotalMs"] = 31
        pub.write(path, self.review)
        self.assertEqual(pub.select(self.report, self.reviews)[0], {"1"})
        local = self.review["local"]
        samples = [dict(s, wasmPrepareMs=10, wasmTotalMs=30) for s in local["compileSamples"]]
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

    def test_missing_review_shows_empty_status_without_binaries(self):
        r = self.render()
        self.assertEqual(r["publication"], dict(total=2, measured=2, published=0, withinTolerance={}))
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
        self.builds[0]["wasmTotalMs"] = 80
        self.assertFalse(pub.select(self.report, self.reviews)[0])
        self.builds[0].update(wasmTotalMs=50, ixgoTotalMs=110, wasmMs=46.201)
        self.assertFalse(pub.select(self.report, self.reviews)[0])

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
