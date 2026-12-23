"""Validate repeated Chrome samples and the statistics carried to Pages."""
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

with patch.object(sys, "path", [str(Path(__file__).resolve().parents[1] / "games"), *sys.path]):
    from ci_report import combine, join, replay_medians
    from report import runtime


def replay(ixgo, wasm, cycles):
    source = dict(firstTick=4, frames=9, fixedTimestep=1 / 60, sha256="a" * 64)

    def sample(fps, native):
        dt = 1000 / fps
        row = dict(id="9", status="ok", input=source, frames=3, firstDraw=4, lastTick=7,
                   intervalCount=3, intervals=[dt] * 3, elapsedMs=3 * dt, fps=fps, maxFPS=90,
                   frameTimeP90Ms=dt, p90Fps=fps, renderer="SwiftShader", buffer=[480, 360],
                   updates=3, logicIntervals=[dt] * 3, logicElapsedMs=3 * dt, logicHz=fps,
                   simulationSpeed=fps / 60, updatesMs=[1, 2, 3])
        if native:
            row.update(guestUpdates=3, allocsPerFrame=12, allocBytesPerFrame=2048,
                       gcCycles=cycles, gcMs=cycles, gcMsPerFrame=cycles / 3)
        return runtime(row, "ok", native)

    game = dict(id="9", replay=source, runtime={"ixgo": sample(ixgo, False), "go2wasm": sample(wasm, True)})
    return dict(runtimeConfig={}, games=[game])


class ReplayTests(unittest.TestCase):
    def setUp(self):
        self.trials = [replay(12, 60, 2), replay(25, 41, 3), replay(33, 55, 1)]

    def test_update_cost_keeps_every_round_in_input_order(self):
        for report, cost in zip(self.trials, [1, 6, 3]):
            report["games"][0]["runtime"]["go2wasm"].update(frames=2, updateMeanMs=cost)
        runs = replay_medians(self.trials)["games"][0]["runtime"]
        self.assertEqual(runs["go2wasm"]["updateMsSamples"], [2/3, 4, 2])
        self.assertEqual(runs["ixgo"]["updateMsSamples"], [2, 2, 2])

    def test_median_preserves_corresponding_timing_and_heap_data(self):
        result = replay_medians(self.trials)
        self.assertEqual(result["runtimeConfig"]["repetitions"], 3)
        runs = result["games"][0]["runtime"]
        self.assertEqual(runs["ixgo"]["fpsSamples"], [12, 25, 33])
        self.assertEqual(runs["ixgo"]["fps"], 25)
        self.assertEqual(runs["go2wasm"]["fpsSamples"], [60, 41, 55])
        self.assertEqual(runs["go2wasm"]["fps"], 55)
        self.assertEqual(runs["go2wasm"]["logicHz"], 55)
        self.assertEqual(runs["go2wasm"]["gcCycles"], 1)
        self.assertEqual(runs["go2wasm"]["elapsedMs"], 3 * (1000 / 55))

    def test_partial_trials_do_not_yield_a_median(self):
        with self.assertRaises(ValueError):
            replay_medians(self.trials[:2])
        self.trials[1]["games"][0]["runtime"]["ixgo"] = {"status": "timeout"}
        runs = replay_medians(self.trials)["games"][0]["runtime"]
        self.assertEqual(runs["ixgo"], {"status": "timeout"})
        self.assertEqual(runs["go2wasm"]["fps"], 55)

    def test_changed_replay_or_diagnostics_rejected_even_for_nonmedian_trial(self):
        game = self.trials[1]["games"][0]
        with patch.dict(game["replay"], sha256="b" * 64), self.assertRaises(ValueError):
            replay_medians(self.trials)
        with patch.dict(game["runtime"]["go2wasm"], buffer=[240, 180]), self.assertRaises(ValueError):
            replay_medians(self.trials)
        del game["runtime"]["go2wasm"]["gcCycles"]
        with self.assertRaises(ValueError):
            replay_medians(self.trials)

    def test_combine_only_requires_60_hz_shards(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            manifest = root / "manifest.csv"
            manifest.write_text("id,suite\n9,favorite\n")
            build = root / "payload/build"
            build.mkdir(parents=True)
            web = root / "payload/web"
            web.mkdir()
            js = """if (path.endsWith(".spx") || path.endsWith('.json')) {}"""
            (web / "game.js").write_text(js)
            hashes = {"ixgo": hashlib.sha256(js.encode()).hexdigest(),
                      "go2wasm": hashlib.sha256(js.replace(") {", ' || path === "game.wasm") {').encode()).hexdigest()}
            sha = "a" * 40
            (build / "compiled.json").write_text(json.dumps({"go2wasm": sha}))
            shard = root / "parts" / f"spx-part-{sha}-60-0"
            shard.mkdir(parents=True)
            browser = dict(measuredAt="0", games=[{"id": "9"}], protocol="paired-ispx-v1",
                           compilerSHA256="h", ixgoHostSHA256="h")
            (shard / "browser.json").write_text(json.dumps(browser))
            raw = dict(player="native", platform="linux", protocol="spx-input-replay-v1", headless=True,
                       viewport=dict(width=480, height=360), games=[dict(id="9", input={"fixedTimestep": 1 / 60})])
            for n, suffix in enumerate(("", "-2", "-3")):
                for engine in ("ixgo", "go2wasm"):
                    (shard / f"{engine}{suffix}.json").write_text(json.dumps(
                        dict(raw, measuredAt=str(n), gameJSSHA256=hashes[engine])))
            with patch("ci_report.MANIFEST", manifest), patch("ci_report.module", return_value={"sha256": "h"}), \
                    patch("ci_report.merge", side_effect=self.trials) as merge:
                result = combine(root, sha, 42, 1)
                flat = root / "parts"
                (flat / "browser.json").write_text(json.dumps(browser))
                with self.assertRaisesRegex(ValueError, "mixed flat and nested"):
                    combine(root, sha, 42, 1)
                (flat / "browser.json").unlink()
                for path in shard.iterdir():
                    path.rename(flat / path.name)
                shard.rmdir()
                shard = flat
                with patch("ci_report.merge", side_effect=self.trials):
                    self.assertEqual(combine(root, sha, 42, 1), result)
                self.assertEqual(result["runtimeConfig"], dict(workload="gameplay-v3", repetitions=3,
                                                               runner="github-actions", runId=42, attempt=1))
                self.assertNotIn("runtime30", result["games"][0])
                self.assertNotIn("replay30", result["games"][0])
                self.assertEqual(merge.call_count, 3)
                with patch("ci_report.merge", side_effect=self.trials), patch("ci_report.sys.platform", "linux"):
                    local = combine(root, sha, None, None, local=True)
                self.assertEqual(local["runtimeConfig"], dict(workload="gameplay-v3", repetitions=3,
                                                              runner="local-chrome"))
                (shard / "ixgo.json").write_text(json.dumps(dict(raw, measuredAt="0", gameJSSHA256=hashes["go2wasm"])))
                with self.assertRaisesRegex(ValueError, "unexpected game.js"):
                    combine(root, sha, 42, 1)
                raw["games"][0]["input"]["fixedTimestep"] = 1 / 30
                (shard / "ixgo.json").write_text(json.dumps(dict(raw, measuredAt="0", gameJSSHA256=hashes["ixgo"])))
                with self.assertRaisesRegex(ValueError, "mismatched 60 Hz"):
                    combine(root, sha, 42, 1)

    def test_same_browser_launch_cannot_count_twice(self):
        with tempfile.TemporaryDirectory() as tmp:
            shard = Path(tmp)
            raw = dict(measuredAt="2026-01-01T11:00:00.000Z", games=[{"id": "9"}])
            previous = {}
            for name in ["ixgo", "ixgo-2"]:
                (shard / (name + ".json")).write_text(json.dumps(raw))
            join([shard], "ixgo", ["9"], previous)
            with self.assertRaises(ValueError):
                join([shard], "ixgo-2", ["9"], previous)

    def test_validate_heap(self):
        from browser_builds import check_heap

        row = self.trials[0]["games"][0]["runtime"]["go2wasm"]
        counts_only = {k: v for k, v in row.items() if k not in ("gcMs", "gcMsPerFrame")}
        self.assertNotIn("gcMs", check_heap("9", counts_only))
        with self.assertRaises(ValueError):
            check_heap("9", dict(counts_only, gcMs=0))
        for key, value in (("allocsPerFrame", -1), ("allocBytesPerFrame", float("nan")),
                           ("gcCycles", False), ("gcCycles", 0), ("gcMsPerFrame", 2), ("gcMs", 1e9)):
            with self.subTest(key=key), self.assertRaises(ValueError):
                check_heap("9", dict(row, **{key: value}))
