"""Offline invariants for the reports published by Page."""
import csv
import hashlib
import io
import json
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import collect
import replay
import spx_collect
from browser_builds import check_material_pixels
from summary import measure, measure_stdlib, summarize


LEGACY = collect.ROOT / "10c1d44c69c889edbc5c702f996749a15de4f5de"
STDLIB = ("package,result,wasm_bytes,run_ns\n"
          "fmt,PASS,100,1250000\nio/fs,PASS,300,2500000\nnet,FAIL,400,\n" +
          "".join(f"pkg{i},UNAVAILABLE,,\n" for i in range(173)))


def timed_copy(folder, *, change_inputs=False):
    """Generate timed data locally. No archive in the repository is mutated."""
    for name in ("testdir.csv", "examples.csv"):
        with (LEGACY / name).open(newline="") as stream:
            rows = list(csv.DictReader(stream))
        fields = list(rows[0]) + ["run_ns"]
        passed = [r for r in rows if r["result"] == "PASS" and r.get("recipe", "run") == "run"]
        for row in passed:
            row["run_ns"] = "1234567"
        if change_inputs:
            passed[0].update(result="TRAP", run_ns="")
            passed[1].update(wasm_bytes="8", run_ns="99999999")
        with (folder / name).open("w", newline="") as stream:
            writer = csv.DictWriter(stream, fieldnames=fields)
            writer.writeheader()
            writer.writerows(reversed(rows))
    items = json.loads((LEGACY / "packages.json").read_text())
    for item in items:
        if item["result"] == "pass":
            item["runMs"] = 0.125
    if change_inputs:
        items[0]["version"] = "v0.0.1"
        items[1]["module"] += "/v2"
        items[2]["package"] += "/other"
        items[3]["bytes"] += 1
    (folder / "packages.json").write_text(json.dumps(items))
    (folder / "summary.json").write_text(json.dumps(summarize(folder, LEGACY.name)))


def runner_fixture(sha, attempt=1):
    # Reuse a complete paired browser sample. Never change the local baseline.
    data = collect.ROOT.parent / "data/games.json"
    report = json.loads(data.read_text())
    report.update(go2wasm=sha, platform="linux/amd64")
    report["browserCompile"].update(go2wasm=sha, harnessPlatform="linux/x64")
    config = report["runtimeConfig"]
    config.update(runner="github-actions", platform="linux", runId=41, attempt=attempt)
    report["idleConfig"] = dict(config, warmupMs=1000, windowMs=3000)
    del report["idleConfig"]["protocol"]
    for g in report["games"]:
        if "replay" in g:
            g.pop("idle", None)
    return report


def zipped(report):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as archive:
        archive.writestr("games.json", json.dumps(report))
    return data.getvalue()


class Reports(unittest.TestCase):
    def test_original_host_guest_provenance_rejects_old_or_tampered_artifacts(self):
        with patch.object(sys, "path", [str(Path(__file__).resolve().parents[1] / "games"), *sys.path]):
            from report import IXGO_SPX_REVISION, SPX_REVISION, original_provenance

        with tempfile.TemporaryDirectory() as tmp:
            build = Path(tmp)
            host = b"\0asm\x01\0\0\0host"
            guest = b"\0asm\x01\0\0\0guest"
            source = b"package main\n"
            (build / "ispx.wasm").write_bytes(host)
            (build / "1.wasm").write_bytes(guest)
            (build / "1.go").write_bytes(source)
            names = ("native.js", "javascript.js", "compiler.worker.js", "compare.js",
                     "compare.worker.js", "original-host.js", "ixgo/ispx.wasm", "ixgo/wasm_exec.js")
            (build / "ixgo").mkdir()
            for name in names:
                (build / name).write_bytes(name.encode())

            def digest(data):
                return {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}

            provenance = {
                "architecture": "original-spx-host-guest-v1",
                "benchSHA": "b" * 40,
                "compilerSHA": "a" * 40,
                "spxRepository": "go-wyvern/spx",
                "spxSHA": SPX_REVISION,
                "ixgoSpxRepository": "goplus/spx",
                "ixgoSpxSHA": IXGO_SPX_REVISION,
                "ixgoBuildPath": "cmd/ispx/build.sh --base",
                "ixgoGoVersion": "go1.26.5",
                "spxVersion": "v4.0.4",
                "hostBuildPath": "cmd/ispx/build.sh --go2wasm",
                "host": digest(host),
                "hostPackages": ["github.com/goplus/spx/v4",
                                 "github.com/goplus/spx/v4/pkg/scratchcompat"],
                "hostBuildTags": ["go2wasm_wide", "ispx_bench"],
                "hostCompileMS": 1.0,
                "buildCommand": "games/ci-build.sh compiler work sha",
                "goVersion": "go1.26.0",
                "compileTimingScope": "original guest compiler",
                "artifactFiles": {name: digest((build / name).read_bytes()) for name in names},
            }
            compiled = {
                "go2wasm": "a" * 40,
                "games": [{"id": "1", "xgoStatus": "ok", "goBytes": len(source),
                           "goSHA256": hashlib.sha256(source).hexdigest(),
                           "wasmStatus": "ok", "wasmBytes": len(guest),
                           "wasmSHA256": hashlib.sha256(guest).hexdigest()}],
                "provenance": provenance,
            }
            self.assertEqual(original_provenance(compiled, build, "b" * 40), provenance)
            for field, value in (("spxSHA", "0" * 40), ("spxRepository", "goplus/spx"),
                                 ("ixgoSpxSHA", "0" * 40), ("ixgoSpxRepository", "go-wyvern/spx"),
                                 ("ixgoBuildPath", "cmd/ispx/build.sh --ai"), ("ixgoGoVersion", "go1.26.0"),
                                 ("spxVersion", "dev"), ("hostBuildPath", "games/runner/build.sh"),
                                 ("hostBuildTags", ["go2wasm_wide", "ispx_go2wasm", "ispx_bench"]),
                                 ("hostPackages", provenance["hostPackages"][:-1])):
                with patch.dict(provenance, {field: value}), self.assertRaises(ValueError):
                    original_provenance(compiled, build, "b" * 40)
            for name in ("1.wasm", "native.js", "ispx.wasm", "ixgo/ispx.wasm", "ixgo/wasm_exec.js"):
                original = (build / name).read_bytes()
                (build / name).write_bytes(original + b"tampered")
                with self.assertRaises(ValueError):
                    original_provenance(compiled, build, "b" * 40)
                (build / name).write_bytes(original)
            with self.assertRaises(ValueError):
                original_provenance(compiled, build, "c" * 40)

    def test_incomplete_failed_matrix_does_not_block_publication(self):
        archive = io.BytesIO()
        with zipfile.ZipFile(archive, "w") as z:
            z.writestr("packages.json", "{}")
        run = dict(id=123, head_sha="a" * 40, conclusion="failure")
        with tempfile.TemporaryDirectory() as work, patch.object(collect, "ROOT", Path(work)), \
                patch.object(collect, "api", return_value=archive.getvalue()):
            collect.mirror(run, {"id": 7}, None)
            self.assertEqual(list(Path(work).iterdir()), [])
            with self.assertRaisesRegex(ValueError, "missing or duplicate result"):
                collect.mirror(dict(run, conclusion="success"), {"id": 7}, None)

    def test_spx_shards_require_complete_unique_ids_and_same_browser(self):
        with patch.object(sys, "path", [str(collect.ROOT.parent / "games"), *sys.path]):
            from ci_report import join
        with tempfile.TemporaryDirectory() as tmp:
            parts = [Path(tmp) / str(i) for i in range(2)]
            for folder in parts:
                folder.mkdir()

            def write(i, key, chrome="same"):
                raw = dict(measuredAt=f"2026-01-0{2-i}", chrome=chrome, games=[dict(id=key)])
                (parts[i] / "ixgo.json").write_text(json.dumps(raw))

            ids = ["257", "30746682"]
            write(0, ids[1])
            write(1, ids[0])
            result = join(parts, "ixgo", ids)
            self.assertEqual([row["id"] for row in result["games"]], ids)
            self.assertEqual(result["measuredAt"], "2026-01-01")
            with self.assertRaises(ValueError):
                join(parts[:1], "ixgo", ids)
            write(1, ids[1])
            with self.assertRaises(ValueError):
                join(parts, "ixgo", ids)
            write(1, ids[0], "different")
            with self.assertRaises(ValueError):
                join(parts, "ixgo", ids)

    def test_spx_trust_pagination_and_missing_workflow(self):
        run = dict(event="push", path=spx_collect.WORKFLOW, status="completed",
                   head_repository={"full_name": collect.REPO}, head_sha="a"*40,
                   head_branch="main", conclusion="success")
        other = [dict(run, event="pull_request"), dict(run, head_repository=None),
                 dict(run, path=".github/workflows/ci.yml"), dict(run, head_branch="feature"),
                 dict(run, status="in_progress"), dict(run, conclusion="cancelled")]
        pages = [{"workflow_runs": [other[0]]*100}, {"workflow_runs": [*other, run]}]
        with patch.object(spx_collect, "api", side_effect=pages) as api:
            self.assertEqual(list(spx_collect.completed_runs()), [run])
            self.assertIn("page=2", api.call_args.args[0])
        for status in (404, 403):
            error = subprocess.CalledProcessError(1, "gh", output=json.dumps({"status": str(status)}).encode())
            with patch.object(spx_collect, "api", side_effect=error):
                if status == 404:
                    self.assertEqual(list(spx_collect.completed_runs()), [])
                else:
                    with self.assertRaises(subprocess.CalledProcessError):
                        list(spx_collect.completed_runs())

    def test_spx_collects_each_commit_and_only_replaces_older_attempts(self):
        validate = runpy.run_path(str(Path(__file__).with_name("site.py")))["validate_games"]
        first, tip = "a"*40, "b"*40
        run = dict(id=41, run_attempt=1, head_sha=tip)
        source = dict(id=41, head_sha=tip, head_branch="main")
        one = dict(id=15, name="spx-"+first, expired=False, size_in_bytes=100, workflow_run=source)
        two = dict(one, id=16, name="spx-"+tip)
        items = [dict(one, workflow_run=dict(source, id=92)), dict(one, expired=True),
                 dict(one, name="spx-build-"+first), two, one]
        with tempfile.TemporaryDirectory() as work, patch.object(spx_collect, "completed_runs", return_value=[run]):
            root = Path(work)
            (root / "games").symlink_to(collect.ROOT.parent / "games")
            folder = root / "data/runner-games"
            earlier = runner_fixture(first)
            newer = runner_fixture(tip)
            earlier["compilerCommitTime"] -= 1
            times = {first: earlier["compilerCommitTime"], tip: newer["compilerCommitTime"]}
            payloads = {15: zipped(earlier), 16: zipped(newer)}

            def api(path, *, binary=False):
                if binary:
                    return payloads[int(path.split("/")[1])]
                return {"artifacts": items}

            with patch.object(spx_collect, "api", side_effect=api), \
                    patch.object(spx_collect, "commit_time", side_effect=lambda sha, head: times[sha]):
                spx_collect.collect(root, validate)
                self.assertEqual({p.stem for p in folder.glob("*.json")}, {first, tip})
                self.assertFalse((root / "data/games.json").exists())
                run["run_attempt"] = 2
                two["id"] = 17
                payloads.clear()  # Successful job 15 is retained on a partial rerun.
                payloads[17] = zipped(runner_fixture(tip, attempt=2))
                spx_collect.collect(root, validate)
                payloads.clear()
                run["run_attempt"] = 1
                spx_collect.collect(root, validate)
                for sha, attempt in ((first, 1), (tip, 2)):
                    saved = json.loads((folder / (sha + ".json")).read_text())
                    self.assertEqual(saved["runtimeConfig"]["attempt"], attempt)

    def test_spx_rejects_mismatched_artifacts_and_measurements(self):
        validate = runpy.run_path(str(Path(__file__).with_name("site.py")))["validate_games"]
        sha = "a"*40
        report = runner_fixture(sha)
        with tempfile.TemporaryDirectory() as work, patch.object(spx_collect, "download", return_value=report):
            root = Path(work)
            for run in (dict(id=42, run_attempt=1), dict(id=41, run_attempt=2)):
                with self.assertRaisesRegex(ValueError, "run and attempt"):
                    spx_collect.mirror(root, sha, run, {}, validate)
            with patch.object(spx_collect, "commit_time", return_value=1), self.assertRaisesRegex(ValueError, "time"):
                spx_collect.mirror(root, sha, dict(id=41, run_attempt=1, head_sha=sha), {}, validate)
            self.assertFalse((root / "data").exists())
        comparison = {"merge_base_commit": {"sha": "c"*40}}
        with patch.object(subprocess, "check_output", return_value=json.dumps(comparison)):
            with self.assertRaisesRegex(ValueError, "not an ancestor"):
                spx_collect.commit_time(sha, "b"*40)
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as archive:
            archive.writestr("games.json", "{}")
            archive.writestr("../other", "not a report")
        with patch.object(spx_collect, "api", return_value=data.getvalue()), self.assertRaises(ValueError):
            spx_collect.download({"id": 1, "size_in_bytes": 100})
        row = next(g for g in report["games"] if not g.get("replay"))
        for obj, changes in ((report, dict(go2wasm="b"*40)), (report, dict(games=report["games"][:-1])),
                             (report, dict(browserCompile={})), (report["runtimeConfig"], dict(runId=True)),
                             (report["runtimeConfig"], dict(platform="darwin")),
                             (report["idleConfig"], dict(warmupMs=0)),
                             (row, dict(idle={})), (row, dict(runtime=row["idle"]))):
            with patch.dict(obj, changes), self.assertRaises(ValueError):
                validate(report, sha, runner=True)

    def test_spx_runner_requires_the_declared_replay_rates(self):
        validate = runpy.run_path(str(Path(__file__).with_name("site.py")))["validate_games"]
        sha = "b7823aa1d9528d61a554324fb80c8956320a2a45"
        report = json.loads((collect.ROOT.parent / "data/runner-games" / (sha + ".json")).read_text())
        validate(report, sha, runner=True)
        config = report["runtimeConfig"]
        del config["measuredAt30"]
        for row in report["games"]:
            del row["replay30"], row["runtime30"]
        with self.assertRaises(ValueError):  # A dual-rate archive still needs both rates.
            validate(report, sha, runner=True)
        config["workload"] = "gameplay-v3"
        validate(report, sha, runner=True)
        row = report["games"][0]
        for obj, change in ((config, {"repetitions": 2}), (config, {"measuredAt30": {}}),
                            (row, {"replay30": row["replay"]}), (row, {"runtime30": row["runtime"]}),
                            (row["replay"], {"fixedTimestep": 1 / 30}),
                            (row["runtime"]["ixgo"], {"fpsSamples": [58, 60]}),
                            (row["runtime"]["ixgo"], {"updateMsSamples": [1, 2]}),
                            (row["runtime"]["ixgo"], {"updateMsSamples": [1, -1, 2]}),
                            (report, {"games": report["games"][:-1]})):
            with self.subTest(keys=list(change)), patch.dict(obj, change), self.assertRaises(ValueError):
                validate(report, sha, runner=True)
        del config["repetitions"]
        with self.assertRaises(ValueError):
            validate(report, sha, runner=True)

    def test_spx_history_retains_both_platforms_and_prefers_latest_runner(self):
        site = runpy.run_path(str(Path(__file__).with_name("site.py")))["main"]
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            api = root / "public/api"
            for name in ("site", "corpus"):
                (root / name).symlink_to(collect.ROOT.parent / name, target_is_directory=True)
            (root / "reports").mkdir()
            (root / "reports" / LEGACY.name).symlink_to(LEGACY, target_is_directory=True)
            folder = root / "data/runner-games"
            folder.mkdir(parents=True)
            index = Path("data/go1.26.0-examples.csv")
            (root / index).symlink_to(collect.ROOT.parent / index)
            baseline = root / "data/games.json"
            shutil.copyfile(collect.ROOT.parent / "data/games.json", baseline)
            local = json.loads(baseline.read_text())
            with patch.dict(site.__globals__, ROOT=root, SITE=api.parent, API=api):
                for sha, offset in [("a"*40, -1), ("b"*40, -2), (local["go2wasm"], 0)]:
                    report = runner_fixture(sha)
                    report["compilerCommitTime"] += offset
                    (folder / (sha + ".json")).write_text(json.dumps(report))
                    site()
                    expected = "a"*40 if offset < 0 else sha
                    self.assertEqual(json.loads((api / "games.json").read_text())["go2wasm"], expected)
                history = json.loads((api / "games-history.json").read_text())["history"]
                self.assertEqual([r["platform"] for r in history], ["linux/amd64"]*2 + [local["platform"], "linux/amd64"])
                self.assertEqual(json.loads(baseline.read_text()), local)

    def test_hosted_bundle_contains_assets_and_compiled_guest_only(self):
        games = Path(__file__).resolve().parents[1] / "games"
        with patch.object(sys, "path", [str(games), *sys.path]):
            player = runpy.run_path(str(games / "static.py"))
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            source, guest, target = root / "g.xbp", root / "game.wasm", root / "g.zip"
            guest.write_bytes(bytes.fromhex("0061736d01000000"))
            with zipfile.ZipFile(source, "w") as z:
                z.writestr("main.spx", "private")
                z.writestr("main.go", "private")
                z.writestr("assets/index.json", '{"maxFPS":30}')
                z.writestr("assets/sprites/A/costume.png", b"image")
            player["bundle"](target, source, guest)
            player["check_bundle"](target)
            with zipfile.ZipFile(target) as z:
                self.assertEqual(set(z.namelist()), {"game.wasm", "assets/index.json", "assets/sprites/A/costume.png"})
                self.assertEqual(z.read("game.wasm"), guest.read_bytes())
                self.assertEqual(json.loads(z.read("assets/index.json"))["maxFPS"], 90)
            with zipfile.ZipFile(source, "a") as z:
                z.writestr("assets/foo.spx", "private")
            with self.assertRaises(ValueError):
                player["bundle"](root / "bad.zip", source, guest)

    def test_live_sources_are_separate_from_assets_and_precompiled_code(self):
        games = Path(__file__).resolve().parents[1] / "games"
        with patch.object(sys, "path", [str(games), *sys.path]):
            sources = runpy.run_path(str(games / "sources.py"))
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            manifest = root / "manifest.csv"
            manifest.write_text("id,suite\n72,favorite\n")
            archive = root / "scripts.zip"
            with zipfile.ZipFile(root / "72.xbp", "w") as z:
                z.writestr("main.spx", "hello")
                z.writestr("test.go", "unrelated")
                z.writestr("assets/index.json", "{}")
            (root / "lab").mkdir()
            (root / "lab/index.js").write_text("return fflate.unzipSync(new Uint8Array(zipped))")
            (root / "catalog.json").write_text(json.dumps(dict(commit="c" * 40, games=[{"id": "72"}])))
            for file in ("engine.zip", "engine.wasm", "ispx.wasm"):
                (root / file).write_bytes(b"runtime")
            (root / "runner.html").write_text(
                '<script src="go.wasm.exec.js"></script><script src="game.js"></script>'
            )
            (root / "game.js").write_text(
                """if (path.endsWith(".spx") || path.endsWith('.json')) {}\n"""
                "const logicReady = !this.workerMode && !this.minigameMode "
                "? fetch(this.wasmURL('ispx.wasm')) : null;\n"
                "fetch(this.assetURLs[this.packName]); await fetch(url); fetch(other);\n"
                "if (this.minigameMode) {} else {\n"
                "            const { instance } = await WebAssembly.instantiateStreaming(logicReady, imports);\n"
                "}\nthis.onProgress(0.5);\n\n        await profiler.profile('engine.init', init);"
            )
            assets = root / "games"
            assets.mkdir()
            with zipfile.ZipFile(assets / "72.zip", "w") as z:
                z.writestr("game.wasm", b"module")
                z.writestr("assets/index.json", "{}")
            with patch.dict(sources["pack"].__globals__, MANIFEST=manifest):
                sources["pack"](root, archive)
                sources["install"](archive, root)
            self.assertEqual(json.loads((assets / "72.json").read_text()), {"main.spx": "hello"})
            self.assertEqual((assets / "72.wasm").read_bytes(), b"module")
            catalog = json.loads((root / "catalog.json").read_text())
            self.assertEqual(catalog["liveCommit"], catalog["commit"])
            self.assertEqual(catalog["engineBytes"], 3 * len(b"runtime"))
            self.assertNotIn("ispx-lite.wasm", catalog["runtime"])
            self.assertEqual(catalog["runtime"]["ispx.wasm"]["sha256"], hashlib.sha256(b"runtime").hexdigest())
            self.assertEqual(catalog["runtime"]["ispx.wasm"]["bytes"], len(b"runtime"))
            self.assertEqual(catalog["games"][0]["assetBytes"], (assets / "72.zip").stat().st_size)
            self.assertEqual(catalog["games"][0]["scriptBytes"], (assets / "72.json").stat().st_size)
            html = (root / "runner.html").read_text()
            self.assertNotIn("go.wasm.exec.js", html)
            self.assertEqual(html.count("native.js"), 1)
            self.assertLess(html.index("game.js"), html.index("native.js"))
            script = (root / "game.js").read_text()
            self.assertEqual(script.count('path === "game.wasm"'), 1)
            self.assertEqual(script.count("this.config.fetchAsset || fetch"), 3)
            self.assertIn("fetch(other)", script)
            with zipfile.ZipFile(assets / "72.zip") as z:
                self.assertEqual(z.namelist(), ["assets/index.json"])
            with self.assertRaises(ValueError):
                sources["validate"]({"main.spx": "", "../other.spx": ""})

    def test_player_uses_only_measurements_matching_the_published_binaries(self):
        games = Path(__file__).resolve().parents[1] / "games"
        with patch.object(sys, "path", [str(games), *sys.path]):
            install = runpy.run_path(str(games / "static.py"))["install_player"]
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            manifest = root / "manifest.csv"
            manifest.write_text("id,suite\n72,favorite\n")
            assets = root / "games/player"
            for folder in (assets, root / "data/games-history", root / "play/games"):
                folder.mkdir(parents=True)
            for name in ("index.html", "player.js", "fps.js", "player.css", "session.js", "loader.js", "assets.worker.js"):
                (assets / name).write_text("new")
            player = root / "play"
            (player / "index.html").write_text("lab")
            host = b"host"
            (player / "ispx.wasm").write_bytes(host)
            guest = bytes.fromhex("0061736d01000000")
            with zipfile.ZipFile(player / "games/72.zip", "w") as z:
                z.writestr("game.wasm", guest)
                z.writestr("assets/index.json", '{"maxFPS":90}')
            commit = "a" * 40
            row = dict(id="72", wasmBytes=len(guest), wasmSHA256=hashlib.sha256(guest).hexdigest(),
                       xgoMs=20, ixgoTotalMs=123, wasmTotalMs=159, ixgoMs=91, wasmMs=72)
            recorded = dict(status="ok", bytes=len(host), sha256=hashlib.sha256(host).hexdigest())
            browser = dict(protocol="paired-workers-v1", browser="Chrome 159", go2wasm=commit,
                           ixgo="v1.2.6", runs=3, games=[row])
            report = dict(go2wasm=commit, runs=3, hosts=dict(go2wasm=recorded),
                          games=[dict(row, wasmStatus="ok", wasmMs=12.8)])
            current = root / "data/games.json"

            def render():
                with patch.dict(install.__globals__, MANIFEST=manifest, __file__=root / "games/static.py"):
                    install(player, commit)
                self.assertEqual((player / "lab.html").read_text(), "lab")
                self.assertEqual((player / "index.html").read_text(), "new")
                self.assertEqual((player / "assets.worker.js").read_text(), "new")
                return json.loads((player / "catalog.json").read_text())

            current.write_text(json.dumps(report))
            self.assertNotIn("comparison", render()["games"][0])  # Native timings alone.
            current.write_text(json.dumps(dict(report, browserCompile=browser)))
            result = render()
            self.assertEqual(result["games"][0]["compilerSHA"], commit)
            self.assertEqual(result["games"][0]["comparison"]["wasmMs"], 72)
            self.assertEqual(result["games"][0]["comparison"]["ixgoTotalMs"], 123)
            (player / "ixgo").mkdir()
            reference = player / "ixgo/ispx.wasm"
            reference.write_bytes(b"ixgo host")
            browser.update(protocol="paired-ispx-v1", compilerSHA256=recorded["sha256"],
                           ixgoHostSHA256=hashlib.sha256(reference.read_bytes()).hexdigest())
            row.update(ixgoPrepareMs=32, wasmPrepareMs=87)
            current.write_text(json.dumps(dict(report, browserCompile=browser)))
            result = render()
            self.assertEqual(result["benchmark"]["protocol"], "paired-ispx-v1")
            self.assertEqual(result["games"][0]["comparison"]["wasmPrepareMs"], 87)
            self.assertEqual(result["games"][0]["comparison"]["ixgoPrepareMs"], 32)
            reference.write_bytes(b"different ixgo host")
            self.assertNotIn("comparison", render()["games"][0])
            reference.write_bytes(b"ixgo host")
            (player / "ispx.wasm").write_bytes(b"HOST")
            self.assertNotIn("comparison", render()["games"][0])
            (player / "ispx.wasm").write_bytes(host)
            row["wasmSHA256"] = "0" * 64
            current.write_text(json.dumps(dict(report, browserCompile=browser)))
            self.assertNotIn("comparison", render()["games"][0])

            build = root / "rebuilt"
            build.mkdir()
            (build / "ispx.wasm").write_bytes(b"full host with compiler")
            (build / "ispx-lite.wasm").write_bytes(b"new host")
            (build / "ixgo").mkdir()
            (build / "ixgo/ispx.wasm").write_bytes(b"measured ixgo")
            for asset in ("javascript.js", "native.js", "ixgo/wasm_exec.js", "compiler.worker.js",
                          "compare.js", "compare.worker.js"):
                (build / asset).write_text(asset)
            new_guest = guest + bytes.fromhex("000100")
            (build / "72.wasm").write_bytes(new_guest)
            with patch.dict(install.__globals__, MANIFEST=manifest, __file__=root / "games/static.py"):
                install(player, commit, build)
            updated = json.loads((player / "catalog.json").read_text())
            self.assertFalse((player / "ispx-lite.wasm").exists())
            self.assertEqual(updated["hostBytes"], len(b"full host with compiler"))
            self.assertEqual((player / "ispx.wasm").read_bytes(), b"full host with compiler")
            self.assertEqual((player / "ixgo/ispx.wasm").read_bytes(), b"measured ixgo")
            self.assertEqual((player / "ixgo/wasm_exec.js").read_text(), "ixgo/wasm_exec.js")
            self.assertEqual((player / "native.js").read_text(), "native.js")
            self.assertEqual((player / "javascript.js").read_text(), "javascript.js")
            self.assertEqual(updated["games"][0]["wasmSHA256"], hashlib.sha256(new_guest).hexdigest())
            self.assertNotIn("comparison", updated["games"][0])
            with zipfile.ZipFile(player / "games/72.zip") as z:
                self.assertEqual(z.read("game.wasm"), new_guest)

    def test_browser_medians_and_input_identity(self):
        from browser_builds import public_games, validate_builds
        times = dict(xgoMs=50, ixgoMs=95, wasmMs=90, ixgoTotalMs=130, wasmTotalMs=190)
        game = dict(id="12", goBytes=100, goSHA256="1"*64, wasmBytes=1000, wasmSHA256="2"*64)
        row = dict(game, samples=[dict(times) for _ in range(3)], **times)
        versions = dict(go2wasm="a"*40, runs=3, spx="v4.0.4", ixgo="v1.2.6")
        bench = dict(versions, protocol="paired-workers-v1", browser="Chrome 159", compilerSHA256="4"*64,
                     ixcompilerSHA256="5"*64, games=[row])
        report = dict(versions, games=[dict(game, ixgoMs=1, wasmMs=3, xgoMs=2)], browserCompile=bench)
        validate_builds(report)
        self.assertEqual(public_games(report)["games"], [game])
        for change in (dict(wasmMs=2), dict(goSHA256="3"*64), dict(ixgoMs=0),
                       dict(samples=row["samples"][:1]), dict(wasmSHA256="6"*64)):
            with self.assertRaises(ValueError):
                validate_builds(dict(report, browserCompile=dict(bench, games=[dict(row, **change)])))

        bench["protocol"] = "paired-ispx-v1"
        with self.assertRaisesRegex(ValueError, "incompatible browser benchmark"):
            validate_builds(report)
        bench["ixgoHostSHA256"] = bench.pop("ixcompilerSHA256")
        with self.assertRaises(ValueError):
            validate_builds(report)  # v1 samples lack independent setup timings.
        row.update(ixgoPrepareMs=35, wasmPrepareMs=100)
        # The median of the paired totals can differ from the sum of medians.
        row["samples"] = [dict(times, ixgoPrepareMs=35, wasmPrepareMs=setup,
                               wasmMs=ms, wasmTotalMs=setup+ms)
                          for setup, ms in [(100, 90), (60, 135), (120, 80)]]
        row["wasmTotalMs"] = 195
        validate_builds(report)
        report["provenance"] = dict(host=dict(sha256=bench["compilerSHA256"]),
                                    artifactFiles={"ixgo/ispx.wasm":dict(sha256=bench["ixgoHostSHA256"])})
        validate_builds(report)
        with patch.dict(bench, ixgoHostSHA256="6"*64), self.assertRaisesRegex(ValueError, "different SPX Hosts"):
            validate_builds(report)
        for k in ("ixgo", "wasm"):
            sample = row["samples"][0]
            sample[k+"TotalMs"] += 1
            with self.assertRaisesRegex(ValueError, "build total differs"):
                validate_builds(report)
            sample[k+"TotalMs"] -= 1

    def test_game_report_follows_the_favorite_manifest(self):
        check = runpy.run_path(str(Path(__file__).with_name("site.py")))["check_games"]
        with tempfile.TemporaryDirectory() as work, patch.dict(check.__globals__, ROOT=Path(work)):
            root = Path(work)
            (root / "corpus").mkdir()
            (root / "data").mkdir()
            manifest = root / "corpus/manifest.csv"
            manifest.write_text("id,suite\n1,favorite\n")
            game = dict(id="1", suite="favorite", ixgoStatus="ok", wasmStatus="external_decl")
            report = dict(go2wasm="a"*40, runs=3, games=[game])

            def verify():
                (root / "data/games.json").write_text(json.dumps(report))
                check()

            verify()  # Legacy data can omit hosts and runtime.
            manifest.write_text("id,suite\n1,favorite\n2,favorite\n")
            with self.assertRaises(ValueError):
                verify()
            report["games"].append(dict(game, id="2"))
            verify()
            game["suite"] = "other"
            manifest.write_text("id,suite\n1,other\n2,favorite\n")
            with self.assertRaises(ValueError):
                verify()
            game["suite"] = "favorite"
            manifest.write_text("id,suite\n1,favorite\n2,favorite\n")
            report["hosts"] = dict(ixgo=dict(status="ok", bytes=1000),
                                   go2wasm=dict(status="unavailable", reason="build failed"))
            verify()
            for host in (dict(status="ok"), dict(status="fail"), dict(status="fail", reason=" "),
                         dict(status="fail", bytes=1000, reason="build failed"),
                         *(dict(status="ok", bytes=x) for x in (False, True, 0, -1, 1.5, float("nan")))):
                report["hosts"]["ixgo"] = host
                with self.subTest(host=host), self.assertRaises(ValueError):
                    verify()

    def test_profile_material_pixels(self):
        check_material_pixels(dict(sand=101, water=376*218-101))
        for value in (None, {}, dict(sand=200), dict(sand=201, water=100),
                      dict(sand=200.5, water=500), dict(sand=376*218, water=200)):
            with self.assertRaises(ValueError):
                check_material_pixels(value)

    def test_merge_prefers_lite_player_and_converts_both_runtimes(self):
        merge = runpy.run_path(str(Path(__file__).resolve().parents[1] / "games/report.py"))["merge"]
        compiled = dict(go2wasm="a"*40, compilerCommitTime=1, go="1.26", spx="v4.0.4", ixgo="v1",
                        platform="linux", games=[dict(id="1", suite="favorite", wasmStatus="failed")])
        settings = dict(chrome="123", platform="linux", headless=True, viewport=[480, 360],
                        warmupMs=1000, windowMs=3000, spx="v4.0.4", measuredAt=1)
        original = dict(settings, ixgo="v1", games=[dict(id="1", status="timeout", frames=1)])
        replacement = dict(settings, player="replacement", games=[dict(id="1", status="guest_missing")])
        browser = dict(browser="Chrome 123", runs=3, games=[dict(id="1")])
        with tempfile.TemporaryDirectory() as work:
            web, build = Path(work), Path(work) / "build"
            build.mkdir()
            manifest = web / "manifest.csv"
            manifest.write_text("id,suite\n1,favorite\n")

            def module(path, prefix, data):
                data = b"\0asm\x01\0\0\0" + data
                path.write_bytes(data)
                return {prefix + "Bytes": len(data), prefix + "SHA256": hashlib.sha256(data).hexdigest()}

            engine = module(web / "engine.wasm", "engine", b"engine")
            original.update(engine, **module(web / "ispx.wasm", "ispx", b"ixgo"))
            replacement.update(engine, **module(build / "host.wasm", "host", b"host"))
            with patch.dict(merge.__globals__, MANIFEST=manifest, ORIGINAL=original["ispxSHA256"],
                            validate_builds=lambda report: None):
                for name in ("ispx.wasm", "ispx-lite.wasm"):
                    with self.subTest(player=name):
                        replacement.update(module(build / name, "ispx", b"host" + name.encode()))
                        report = merge(compiled, original, replacement, web, build, browser)
                        self.assertEqual(report["hosts"]["go2wasm"]["sha256"], replacement["ispxSHA256"])
                        self.assertEqual(report["games"][0]["runtime"],
                                         dict(ixgo=dict(status="timeout"), go2wasm=dict(status="guest_missing")))

                player = build / "ispx-lite.wasm"
                replacement.update(player="native", **module(player, "ispx", b"direct"))
                replacement.update(module(player, "host", b"direct"))
                report = merge(compiled, original, replacement, web, build, browser)
                host = report["hosts"]["go2wasm"]
                self.assertEqual(host["hostBytes"], host["bytes"])
                self.assertEqual(host["hostSHA256"], host["sha256"])
                replacement.update(module(player, "ispx", b"host"))
                replacement.update(module(player, "host", b"host"))
                with self.assertRaisesRegex(ValueError, "nested host"):
                    merge(compiled, original, replacement, web, build, browser)

    def test_replay_coverage_and_timing(self):
        check = runpy.run_path(str(Path(__file__).with_name("site.py")))["check_runtime"]
        convert = runpy.run_path(str(Path(__file__).resolve().parents[1] / "games/report.py"))["runtime"]
        row = dict(id="1", ixgoStatus="ok", wasmStatus="ok")
        absent = dict(status="no_replay")
        check(dict(row, runtime=dict(ixgo=absent, go2wasm=absent)), replay=True)
        source = dict(kind="recording", sha256="f"*64, firstTick=6, frames=12, fixedTimestep=1/30)
        sample = dict(id="1", status="ok", maxFPS=90, updates=4, frames=4, intervalCount=4,
                      elapsedMs=80, intervals=[10, 20, 20, 30], fps=50, p90Fps=100,
                      frameTimeP90Ms=30, firstDraw=6, lastTick=10, input=source)
        timed = dict(sample, updatesMs=[2, 3, 8, 7], renderer="SwiftShader", buffer=[480, 360])
        metrics = convert(timed, "ok", False)
        self.assertEqual(metrics["updateMeanMs"], 5)
        self.assertEqual(metrics["updateP90Ms"], 8)
        self.assertEqual(metrics["overBudget"], 3)
        # One update produces no frame. Rate denominators are independent.
        dual = dict(timed, id="257", logicIntervals=[20, 20, 30, 30], logicElapsedMs=100,
                    logicHz=40, simulationSpeed=40/30, activityCount=2, frames=3, intervalCount=3,
                    fps=37.5, intervals=[10, 20, 50], frameTimeP90Ms=50, updatesMs=[2, 3, 8])
        measurement = convert(dual, "ok", False)
        self.assertEqual(measurement["activityHz"], 20)
        self.assertEqual(measurement["fps"], 37.5)
        self.assertEqual(measurement["logicHz"], 40)
        validate = runpy.run_path(str(Path(__file__).with_name("site.py")))["check_gameplay"]
        case = dict(id="257", replay=source, runtime={"ixgo": measurement})
        self.assertEqual(convert(dual, "ok", True), measurement)
        # Older reports still validate their extra counter when present.
        convert(dict(dual, guestUpdates=3), "ok", True)
        for invalid in (2, 9):
            with self.assertRaises(ValueError):
                convert(dict(dual, guestUpdates=invalid), "ok", True)
        validate(case, 30)
        with self.assertRaises(ValueError):
            validate(case, 60)
        for change in (dict(simulationSpeed=1), dict(logicHz=37.5), dict(logicElapsedMs=80),
                       dict(updates=3), dict(activityCount=-1), dict(activityCount=5, activityHz=50)):
            with self.assertRaises(ValueError):
                convert(dict(dual, **change), "ok", False)
            with self.assertRaises(ValueError):
                validate(dict(case, runtime={"ixgo": dict(measurement, **change)}), 30)
        with self.assertRaises(ValueError):
            validate(dict(case, runtime={"ixgo": dict(measurement, buffer=[240, 180])}), 30)
        pixels = {"sand": 405, "water": 681}
        colored = dict(timed, id="30746682", input=dict(source, kind="sand-water"), materialPixels=pixels)
        confirmed = convert(colored, "ok", False)
        self.assertEqual(confirmed["materialPixels"], pixels)
        with self.assertRaises(ValueError):
            convert(dict(colored, materialPixels={"sand": 405, "water": 0}), "ok", False)
        for costs in ([1], [20, 20, 20, 21], [1, 1, -1, 1], [1, 1, float("nan"), 1]):
            with self.assertRaises(ValueError):
                convert(dict(timed, updatesMs=costs), "ok", False)
        ix = convert(sample, "ok", False)
        guest = convert(sample, "ok", True)
        game = dict(row, runtime=dict(ixgo=ix, go2wasm=guest), replay=source)
        check(game, replay=True)
        for change in [dict(lastTick=9), dict(firstDraw=7), dict(intervals=[10, 19, 20, 30])]:
            with self.assertRaises(ValueError):
                convert(dict(sample, **change), "ok", False)
        for change in [dict(replay=None), dict(replay=dict(source, sha256="bad")),
                       dict(runtime=dict(ixgo=ix, go2wasm=absent)),
                       dict(runtime=dict(ixgo=ix, go2wasm=dict(guest, lastTick=8)))]:
            with self.assertRaises(ValueError):
                check(dict(game, **change), replay=True)
        with self.assertRaises(ValueError):
            check(game)

    def test_frame_percentiles_are_verified_before_publication(self):
        report = runpy.run_path(str(Path(__file__).resolve().parents[1] / "games/report.py"))
        # The two P90s come from opposite tails of the intervals.
        row = dict(id="1", status="ok", maxFPS=90, frames=11, updates=11, guestUpdates=11,
                   elapsedMs=200, fps=55, intervals=[10, 12, 14, 15, 16, 18, 20, 22, 24, 30],
                   p90Fps=1000/12, frameTimeP90Ms=24, intervalCount=10)
        sample = report["runtime"](row, "ok", True)
        self.assertNotIn("intervals", sample)
        self.assertEqual(sample["frameTimeP90Ms"], 24)
        self.assertEqual(sample["p90Fps"], 1000/12)
        for change in (dict(intervalCount=9), dict(p90Fps=1000/24), dict(frameTimeP90Ms=10),
                       dict(guestUpdates=0), dict(intervals=[0]*10), dict(maxFPS=30)):
            with self.assertRaises(ValueError):
                report["runtime"]({**row, **change}, "ok", True)
        self.assertEqual(report["runtime"](dict(row, status="timeout"), "ok", True),
                         dict(status="timeout"))

    def test_retry_only_recovers_a_blank_game_with_the_same_module(self):
        retry = runpy.run_path(str(Path(__file__).resolve().parents[1] / "games/report.py"))["recover_blank_frame"]
        original = dict(chrome="X", games=[dict(id="1", status="blank_canvas", guestSHA256="a")])
        rerun = dict(chrome="X", measuredAt="test", games=[dict(id="1", status="ok", guestSHA256="b")])
        with self.assertRaises(ValueError):
            retry(original, rerun)
        rerun["games"][0]["guestSHA256"] = "a"
        retry(original, rerun)
        self.assertEqual(original["games"][0]["retry"]["firstStatus"], "blank_canvas")
        with self.assertRaises(ValueError):
            retry(original, rerun)

    def test_game_publication_retains_previous_sha(self):
        publish = runpy.run_path(str(Path(__file__).resolve().parents[1] / "games/report.py"))["publish"]
        first = {"compilerCommitTime": 1700000000, "go2wasm": "a"*40}
        second = {"compilerCommitTime": 1700000001, "go2wasm": "b"*40}
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            for item in (first, second, second):
                publish(root, item, json.dumps(item))
            self.assertEqual(json.loads((root / "games.json").read_text()), second)
            self.assertEqual(json.loads((root / "games-history" / ("a"*40+".json")).read_text()), first)
            with self.assertRaises(ValueError):
                publish(root, first, json.dumps(first))

    def test_project_copy_changes_only_the_fps_cap(self):
        prepare = runpy.run_path(str(Path(__file__).resolve().parents[1] / "games/prepare.py"))["prepare"]
        before, after = io.BytesIO(), io.BytesIO()
        with zipfile.ZipFile(before, "w") as archive:
            archive.writestr("assets/index.json", b'{"maxFPS": 30,"foo": 300}')
            archive.writestr("main.spx", b"script")
        original = before.getvalue()
        prepare(before, after)
        self.assertEqual(before.getvalue(), original)
        with zipfile.ZipFile(after) as result:
            self.assertEqual(result.read("assets/index.json"), b'{"maxFPS": 90,"foo": 300}')
            self.assertEqual(result.read("main.spx"), b"script")

    def test_game_history_uses_commit_order_and_prefers_the_current_report(self):
        history = runpy.run_path(str(Path(__file__).with_name("site.py")))["game_history"]
        with tempfile.TemporaryDirectory() as work, patch.dict(history.__globals__, ROOT=Path(work)):
            root = Path(work)
            (root / "corpus").mkdir()
            (root / "corpus/manifest.csv").write_text("id,suite\n1,favorite\n2,favorite\n")
            folder = root / "data/games-history"
            folder.mkdir(parents=True)
            game = dict(id="2", suite="favorite", ixgoStatus="ok", ixgoMs=3.5)
            oldest = dict(go2wasm="b"*40, compilerCommitTime=1700000000, runs=1, games=[game])
            middle = dict(oldest, go2wasm="a"*40, compilerCommitTime=1700000010)
            latest = dict(oldest, go2wasm="c"*40, compilerCommitTime=1700000020,
                          games=[dict(game, id="1"), game], hosts={"ixgo": {"status": "ok", "bytes": 42}})
            (root / "data/games.json").write_text(json.dumps(latest))
            self.assertEqual(history(), [latest])
            for row in (oldest, middle, dict(latest, games=[game])):
                (folder / (row["go2wasm"] + ".json")).write_text(json.dumps(row))
            self.assertEqual(history(), [oldest, middle, latest])
            (folder / (latest["go2wasm"] + ".json")).write_text(json.dumps(dict(latest, compilerCommitTime=1700000001)))
            with self.assertRaisesRegex(ValueError, "inconsistent"):
                history()
            (folder / (latest["go2wasm"] + ".json")).unlink()
            for change in (dict(go2wasm="d"*40), dict(games=[]), dict(games=[game, game]),
                           dict(games=[dict(game, suite="other")]), dict(games=[dict(game, id="3")]),
                           *(dict(compilerCommitTime=t) for t in (None, 0, True, 3.5, 1700000000000, 1700000030))):
                (folder / (oldest["go2wasm"] + ".json")).write_text(json.dumps({**oldest, **change}))
                with self.subTest(change=change), self.assertRaises(ValueError):
                    history()

    def test_game_fps_requires_consistent_measurements_and_complete_game_build(self):
        check = runpy.run_path(str(Path(__file__).with_name("site.py")))["check_runtime"]
        sample = dict(status="ok", frames=90, updates=91, guestUpdates=91, maxFPS=90, elapsedMs=1500.0, fps=60.0)
        for backend, field in (("ixgo", "ixgoStatus"), ("go2wasm", "wasmStatus")):
            game = dict(id="1", ixgoStatus="ok", wasmStatus="ok", runtime={backend: sample},
                        expressions=dict(ixgoStatus="ok", wasmStatus="ok"))
            check(game)
            game[field] = "failed"
            with self.assertRaises(ValueError):
                check(game)
            game["runtime"][backend] = dict(status="skipped")
            check(game)
            game[field] = "ok"
            game["runtime"][backend] = dict(sample, fps=60.04, updates=89)
            check(game)
            timed = dict(sample, intervalCount=89, p90Fps=72, frameTimeP90Ms=19.5)
            game["runtime"][backend] = timed
            check(game)
            for key in ("intervalCount", "p90Fps", "frameTimeP90Ms"):
                for value in (None, -1, 0, False, float("nan"), float("inf")):
                    game["runtime"][backend] = {**timed, key: value}
                    with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                        check(game)
            if backend == "go2wasm":
                game["runtime"][backend] = dict(sample, guestUpdates=0)
                with self.assertRaises(ValueError):
                    check(game)
            for bad in (dict(sample, maxFPS=30), dict(sample, updates=88), dict(sample, fps=60.06), dict(sample, frames=90.0),
                        dict(sample, p90Fps=72), dict(timed, intervalCount=90), dict(timed, intervalCount=89.0),
                        dict(status="failed", p90Fps=72),
                        dict(status="failed", fps=None), dict(status="timeout", fps=60),
                        dict(status="ok", fps=60), dict(fps=60)):
                game["runtime"][backend] = bad
                with self.subTest(backend=backend, sample=bad), self.assertRaises(ValueError):
                    check(game)
            for key in ("frames", "elapsedMs", "fps"):
                for value in (0, -1, True, float("nan"), float("inf")):
                    game["runtime"][backend] = {**sample, key: value}
                    with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                        check(game)

    def test_stdlib_counts_all_packages_but_measures_only_passes(self):
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "stdlib.csv"
            path.write_text(STDLIB)
            result = measure_stdlib(path)
            items = result.pop("items")
            self.assertEqual(result, dict(total=176, eligible=176, passed=2, unavailable=173,
                                          failed=1, medianRunMs=1.875, medianBytes=200))
            self.assertEqual(items[0], dict(package="fmt", result="PASS", bytes=100, runMs=1.25))
            self.assertEqual(items[2], dict(package="net", result="FAIL", bytes=None, runMs=None))
            for old, new in (("package,", "id,"), ("net,FAIL,400,\n", ""), ("net,", "fmt,"),
                             ("net,", "io/internal/test,"), ("FAIL,", "SKIP,"), ("400,", "400,1"),
                             ("100,", "0,"), ("1250000", ""), ("1250000", "1.5"),
                             ("UNAVAILABLE,,", "UNAVAILABLE,,0")):
                path.write_text(STDLIB.replace(old, new, 1))
                with self.subTest(old=old, new=new), self.assertRaises(ValueError):
                    measure_stdlib(path)

    def test_extra_examples_keep_failures_outside_the_original_cohort(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            timed_copy(root)
            baseline = summarize(root, LEGACY.name)
            path = root / "examples-extra.csv"
            header = "package,example,result,detail,wasm_bytes,run_ns\n"
            path.write_text(header + "net,ExamplePipe,TIMEOUT,timeout,40,\nnet,ExampleIP,IMPORT,netip,,\n")
            current = summarize(root, LEGACY.name)
            extra = current.pop("examplesExtra")
            self.assertEqual(current, baseline)
            self.assertEqual(extra, dict(total=2, eligible=2, passed=0, medianBytes=None,
                                         minBytes=None, maxBytes=None, sumBytes=0,
                                         outcomes={"TIMEOUT": 1, "IMPORT": 1}))
            for bad in ("bytes,ExampleBuffer,PASS,,40,1000\n", "net,ExampleIP,TRAP,,40,1\n",
                        "net,ExampleIP,PASS,,40,\n", "net,ExampleIP,SKIP,,,\n",
                        "net,ExampleIP,PASS,,40,1000\n" * 2):
                path.write_text(header + bad)
                with self.subTest(row=bad), self.assertRaises(ValueError):
                    summarize(root, LEGACY.name)

    def test_optional_suites_are_verified_and_published_only_when_present(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            artifact = root / "artifact"
            artifact.mkdir()
            timed_copy(artifact)
            old_summary = (artifact / "summary.json").read_text()
            raw = artifact / "stdlib.csv"
            raw.write_text(STDLIB)
            extra = artifact / "examples-extra.csv"
            extra.write_text("package,example,result,detail,wasm_bytes,run_ns\n"
                             "net,ExamplePipe,PASS,,40,1234000\nnet,ExampleIP,TIMEOUT,timeout,40,\n")
            report = summarize(artifact, LEGACY.name)
            run = dict(head_sha=LEGACY.name, id=1, run_attempt=1, created_at="2026-01-01",
                       conclusion="success")

            def mirror():
                data = io.BytesIO()
                with zipfile.ZipFile(data, "w") as z:
                    for f in artifact.iterdir():
                        z.write(f, f.name)
                with patch.object(collect, "ROOT", root / "reports"), \
                        patch.object(collect, "api", return_value=data.getvalue()):
                    collect.mirror(run, {"id": 1}, None)

            site = runpy.run_path(str(Path(__file__).with_name("site.py")))["main"]
            api = root / "public/api"
            for name in ("site", "corpus", "data"):
                (root / name).symlink_to(LEGACY.parents[1] / name, target_is_directory=True)
            with self.assertRaises(ValueError):
                mirror()  # CSV exists but the summary omits it.
            (artifact / "summary.json").write_text(json.dumps(report))
            mirror()
            with patch.dict(site.__globals__, ROOT=root, SITE=api.parent, API=api):
                site()
                games = json.loads((api / "games-history.json").read_text())["history"]
                runs = [g for g in games if g.get("runtimeConfig", {}).get("runner") == "github-actions"]
                self.assertEqual((runs or games)[-1], json.loads((api / "games.json").read_text()))
                self.assertEqual((api / "stdlib.csv").read_text(), STDLIB)
                history = json.loads((api / "history.json").read_text())
                self.assertEqual(history[0]["stdlib"], report["stdlib"])
                self.assertEqual(history[0]["examplesExtra"]["outcomes"], {"PASS": 1, "TIMEOUT": 1})
                self.assertEqual(history[0]["examplesExtra"]["medianRunMs"], 1.234)
                self.assertEqual((api / "examples-extra.csv").read_bytes(), extra.read_bytes())
                extra.unlink()
                with self.assertRaises(ValueError):
                    mirror()  # The summary claims more examples but there is no CSV.
                raw.unlink()
                with self.assertRaises(ValueError):
                    mirror()  # The summary claims stdlib but there is no CSV.
                (artifact / "summary.json").write_text(old_summary)
                mirror()
                site()
                self.assertFalse((api / "stdlib.csv").exists())
                self.assertFalse((api / "examples-extra.csv").exists())
                self.assertNotIn("examplesExtra", json.loads((api / "latest.json").read_text()))
                self.assertNotIn("stdlib", json.loads((api / "latest.json").read_text()))
                raw.write_text(STDLIB)
                (artifact / "audit.json").write_text(json.dumps({"sha": LEGACY.name}))
                with patch.object(replay, "REPORTS", root / "reports"):
                    replay.archive(artifact, 123, audit=True)
                site()
                latest = json.loads((api / "latest.json").read_text())
                self.assertEqual(latest["stdlib"], dict(report["stdlib"], replayId=123))
                self.assertNotIn("replayId", latest)
                self.assertEqual((api / "stdlib.csv").read_bytes(), raw.read_bytes())

    def test_audit_validates_baseline_and_uses_native_results_first(self):
        with tempfile.TemporaryDirectory() as work, patch.object(replay, "REPORTS", Path(work)):
            root = Path(work)
            folder = root / LEGACY.name
            shutil.copytree(LEGACY, folder)
            (root / "audit.json").write_text(json.dumps({"sha": LEGACY.name}))
            (root / "stdlib.csv").write_text(STDLIB)
            with self.assertRaisesRegex(ValueError, "linux/amd64"):
                replay.archive(root, 7, audit=True)
            (folder / "run.json").write_text(json.dumps({"platform": "linux/amd64"}))
            for bad_id in (False, 0, -1, 2**53):
                with self.assertRaises(ValueError):
                    replay.archive(root, bad_id, audit=True)
            replay.archive(root, 7, audit=True)
            self.assertFalse((folder / "stdlib.csv").exists())
            self.assertEqual((folder / "summary.json").read_bytes(), (LEGACY / "summary.json").read_bytes())
            audit = folder / "audit"
            for meta in (dict(sha=LEGACY.name, replayId=True), dict(sha="a"*40, replayId=7)):
                (audit / "run.json").write_text(json.dumps(meta))
                with self.assertRaises(ValueError):
                    replay.history_entry(folder)
            replay.archive(root, 7, audit=True)
            (audit / "stdlib.csv").write_text(STDLIB.replace("PASS", "UNKNOWN"))
            with self.assertRaises(ValueError):
                replay.history_entry(folder)
            (audit / "stdlib.csv").write_text(STDLIB)
            (folder / "stdlib.csv").write_text(STDLIB.replace("1250000", "1000000"))
            native = summarize(folder, LEGACY.name)
            (folder / "summary.json").write_text(json.dumps(native))
            self.assertEqual(replay.history_entry(folder), native)
            with_revision = dict(native, benchSHA="f" * 40)
            (folder / "summary.json").write_text(json.dumps(with_revision))
            self.assertEqual(replay.history_entry(folder), with_revision)

    def test_exclusions_cannot_hide_a_regression(self):
        ref = next(p for p in collect.ROOT.iterdir() if (p / "summary.json").exists())
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work) / ref.name
            shutil.copytree(ref, folder)
            expected = json.loads((ref / "summary.json").read_text())
            expected.pop("benchSHA", None)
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
        ref = LEGACY
        expected = json.loads((ref / "summary.json").read_text())
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            timed_copy(folder)
            packages = folder / "packages.json"
            items = expected["packages"]["items"]
            for item in items:
                if item["result"] == "pass":
                    item["runMs"] = 0.125
            expected["run"]["medianRunMs"] = expected["examples"]["medianRunMs"] = 1.234567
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

    def test_replay_joins_only_identical_passes_without_editing_the_original(self):
        with tempfile.TemporaryDirectory() as work, patch.object(replay, "REPORTS", Path(work)):
            root = Path(work)
            folder = root / LEGACY.name
            timed_copy(root, change_inputs=True)
            with self.assertRaises(ValueError):
                replay.archive(root, 7)  # The SHA has no original yet.
            shutil.copytree(LEGACY, folder)
            with self.assertRaisesRegex(ValueError, "linux/amd64"):
                replay.archive(root, 7)
            (folder / "run.json").write_text(json.dumps({"platform": "linux/amd64"}))
            original = {f: f.read_bytes() for f in folder.iterdir() if f.name != "timings.json"}
            self.assertEqual(replay.archive(root, 7), dict(runNs=944, examplesNs=582, packagesMs=3))
            result = replay.history_entry(folder)
            self.assertEqual(result["replayId"], 7)
            self.assertEqual(result["run"]["timed"], 944)
            self.assertEqual(result["run"]["passed"], 946)
            self.assertEqual(result["examples"]["timed"], 582)
            self.assertEqual(result["examples"]["medianRunMs"], 1.234567)
            self.assertNotIn("medianRunMs", result["compile"])
            self.assertEqual([p.get("runMs") for p in result["packages"]["items"]],
                             [None] * 4 + [0.125] * 3)
            self.assertEqual({f: f.read_bytes() for f in original}, original)
            (root / "summary.json").write_text(json.dumps({"sha": LEGACY.name}))
            with self.assertRaises(ValueError):
                replay.archive(root, 8)

    def test_replay_is_revalidated_and_native_measurements_win(self):
        with tempfile.TemporaryDirectory() as work, patch.object(replay, "REPORTS", Path(work)):
            root = Path(work)
            folder = root / LEGACY.name
            shutil.copytree(LEGACY, folder)
            (folder / "run.json").write_text(json.dumps({"platform": "linux/amd64"}))
            timed_copy(root)
            replay.archive(root, 7)
            timings = folder / "timings.json"
            data = json.loads(timings.read_text())
            for change in (dict(sha="a"*40), dict(replayId=False), dict(runNs=[["235.go", 8, 10]]),
                           dict(examplesNs=data["examplesNs"][:1]*2),
                           dict(packagesMs=[[*data["packagesMs"][0][:-1], -1]])):
                timings.write_text(json.dumps({**data, **change}))
                with self.assertRaises(ValueError):
                    replay.history_entry(folder)
            timed_copy(folder)
            data["runNs"][0][-1] = 100
            data["packagesMs"][0][-1] = 900
            timings.write_text(json.dumps(data))
            self.assertEqual(replay.history_entry(folder), summarize(folder, LEGACY.name))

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
