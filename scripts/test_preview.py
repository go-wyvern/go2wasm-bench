import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import preview
from publication import read, write


SHA = "a" * 40
BENCH = "b" * 40


class PreviewTests(unittest.TestCase):
    def setUp(self):
        self.run = dict(id=42, head_sha=SHA, head_branch="main", event="push",
                        head_repository=dict(full_name=preview.REPO), path=preview.WORKFLOW,
                        status="in_progress", conclusion=None, referenced_workflows=[dict(
                            path=f"go-wyvern/go2wasm-bench/{preview.WORKFLOW}@{BENCH}", sha=BENCH)])
        self.job = dict(head_sha=SHA, name=f"games ({SHA}) / build", conclusion="success",
                        steps=[dict(name=preview.SMOKE, conclusion="success")])
        self.selection = dict(compiler=SHA, bench=BENCH, run=42)

    def test_build_can_publish_during_chrome(self):
        pending = dict(self.run, id=43)
        jobs = lambda i: [self.job] if i == 42 else []
        self.assertEqual(preview.choose([self.run, pending], dict(runId=41), jobs), self.selection)
        for wrong in (dict(self.run, event="pull_request"), dict(self.run, head_branch="other"),
                      dict(self.run, referenced_workflows=[]), dict(self.run, head_repository=None)):
            self.assertIsNone(preview.ready(wrong, [self.job]))
        for job in (dict(self.job, conclusion=None), dict(self.job, head_sha=BENCH),
                    dict(self.job, steps=[]), dict(self.job, steps=[dict(name=preview.SMOKE, conclusion="failure")])):
            self.assertIsNone(preview.ready(self.run, [job]))

    def test_late_benchmark_cannot_roll_back_player(self):
        jobs = Mock()
        with self.assertRaises(ValueError):
            preview.choose([self.run], dict(runId=43), jobs)
        jobs.assert_not_called()

    def test_unchanged_schedule_skips_download(self):
        with patch.object(preview.subprocess, "check_output", return_value=b'{"runId":42,"siteRevision":"same"}'), \
                patch.object(preview, "api", return_value={"workflow_runs": [self.run]}) as api:
            self.assertIsNone(preview.select("same", True))
            self.assertEqual(api.call_count, 1)

    def assemble(self, measured=False, corrupt=False):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        (root / "api").mkdir()
        player = root / "staging"
        (player / "games").mkdir(parents=True)
        host = player / "ispx.wasm"
        host.write_bytes(b"\0asm\x01\0\0\0")
        provenance = dict(host=preview.module(host), artifactFiles={}, spxSHA="s", ixgoSpxSHA="i")
        guest = player / "games/1.wasm"
        guest.write_bytes(host.read_bytes())
        row = dict(id="1", wasmStatus="ok", wasmSHA256=preview.module(guest)["sha256"], wasmBytes=8)
        if corrupt:
            guest.write_bytes(host.read_bytes() + b"x")
        write(player / "catalog.json", dict(commit=SHA, liveCommit=SHA, runtime={"ispx.wasm": provenance["host"]},
                                            games=[dict(row, comparison={"wasmMs": 1})], benchmark={"go2wasm": SHA}))
        write(root / "api/games.json", dict(go2wasm=SHA if measured else BENCH, games=[row],
                                          runtimeConfig={"runId": 42}, provenance=provenance, publication={}))
        with patch.object(preview, "verify", return_value=(provenance, {"1": row})):
            preview.install(dict(self.selection, site="site"), root, player, root)
        return read(root / "play/catalog.json")

    def test_different_versions_keep_their_own_data(self):
        catalog = self.assemble()
        self.assertEqual(catalog["games"][0]["compilerSHA"], SHA)
        self.assertEqual(catalog["benchmarkCommit"], BENCH)
        self.assertNotIn("benchmark", catalog)
        self.assertNotIn("comparison", catalog["games"][0])
        self.assertIn("comparison", self.assemble(measured=True)["games"][0])
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            self.assemble(corrupt=True)
