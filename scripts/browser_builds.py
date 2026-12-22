"""Verify paired Chrome measurements before publishing a game snapshot."""
import math
import re
from statistics import median


HEAP_FIELDS = frozenset({"allocBytesPerFrame", "allocsPerFrame", "gcCycles", "gcMs", "gcMsPerFrame"})


def check_heap(label, row):
    """GC timing is optional on hosts that expose counts only."""
    metrics = {k: v for k, v in row.items() if k in HEAP_FIELDS}
    if (not {"allocBytesPerFrame", "allocsPerFrame", "gcCycles"} <= metrics.keys()
            or type(metrics["gcCycles"]) is not int
            or any(type(v) not in (int, float) or not math.isfinite(v) or v < 0 for v in metrics.values())):
        raise ValueError(f"{label}: invalid allocation or GC counters")
    if {"gcMs", "gcMsPerFrame"}.intersection(metrics):
        if (not {"gcMs", "gcMsPerFrame"} <= metrics.keys()
                or metrics["gcMs"] > row["elapsedMs"] + .01
                or (not metrics["gcCycles"] and metrics["gcMs"] != 0)
                or not math.isclose(metrics["gcMsPerFrame"] * row["frames"], metrics["gcMs"])):
            raise ValueError(f"{label}: invalid GC timing")
    return metrics


def check_material_pixels(pixels):
    # Interior of the 480 x 360 stage, excluding the toolbar and frame.
    if (not isinstance(pixels, dict) or set(pixels) != {"sand", "water"}
            or any(type(n) is not int or n <= 100 for n in pixels.values())
            or sum(pixels.values()) > 376 * 218):
        raise ValueError("invalid SPX material coverage")


def validate_builds(report):
    bench = report.get("browserCompile")
    if bench is None:  # Historical snapshots have only sizes and runtime observations.
        return
    protocol = bench.get("protocol")
    paired_hosts = protocol == "paired-ispx-v1"
    ixgo_hash = "ixgoHostSHA256" if paired_hosts else "ixcompilerSHA256"
    if (protocol not in ("paired-workers-v1", "paired-workers-v2", "paired-ispx-v1") or bench.get("runs") != 3
            or bench["runs"] != report["runs"] or not bench["browser"].startswith("Chrome ")
            or any(bench[k] != report[k] for k in ("go2wasm", "ixgo", "spx"))
            or not all(re.fullmatch("[a-f0-9]{64}", bench.get(k, ""))
                       for k in ("compilerSHA256", ixgo_hash))):
        raise ValueError("incompatible browser benchmark")
    if paired_hosts and "provenance" in report:
        provenance = report["provenance"]
        ixgo = provenance.get("artifactFiles", {}).get("ixgo/ispx.wasm", {})
        if (ixgo.get("sha256") != bench[ixgo_hash]
                or provenance.get("host", {}).get("sha256") != bench["compilerSHA256"]):
            raise ValueError("browser compilation used different SPX Hosts")
    rows = report["games"]
    if [g["id"] for g in bench["games"]] != [g["id"] for g in rows]:
        raise ValueError("expected one browser build per game in manifest order")
    for g, row in zip(rows, bench["games"]):
        if (any(g[k] != row[k] for k in ("wasmBytes", "wasmSHA256", "goBytes"))
                or not re.fullmatch("[a-f0-9]{64}", row["goSHA256"])
                or ("goSHA256" in g and g["goSHA256"] != row["goSHA256"])):
            raise ValueError("browser inputs or output differ for " + g["id"])
        samples = row["samples"]
        metrics = {"xgoMs", "ixgoTotalMs", "wasmTotalMs"}
        if paired_hosts or protocol == "paired-workers-v2":
            metrics.update(("ixgoMs", "wasmMs", "ixgoPrepareMs", "wasmPrepareMs"))
        elif "ixgoMs" in row or "wasmMs" in row:
            metrics.update(("ixgoMs", "wasmMs"))
        if not metrics.issubset(row) or len(samples) != bench["runs"] or any(set(s) != metrics for s in samples):
            raise ValueError("incomplete browser measurements")
        for s in samples:
            if (not all(type(v) in (float, int) and math.isfinite(v) and v > 0 for v in s.values())
                    or any(s.get(k + "Ms", 0) > s[k + "TotalMs"] for k in ("ixgo", "wasm"))):
                raise ValueError("invalid build duration")
            # Each field is rounded to 0.001 ms after adding raw durations.
            if (paired_hosts or protocol == "paired-workers-v2") and any(
                    abs(s[k + "PrepareMs"] + s[k + "Ms"] - s[k + "TotalMs"]) > 0.001001
                    for k in ("ixgo", "wasm")):
                raise ValueError("build total differs from setup + compile")
        for key in metrics:
            if row[key] != median(s[key] for s in samples):
                raise ValueError(f"{g['id']}: wrong browser median for {key}")


def public_games(report):
    # Preserve the original archive on disk. API consumers should not
    # accidentally pick up a native timing when browser samples are absent.
    def without_native(row):
        return {k: v for k, v in row.items() if k not in ("xgoMs", "ixgoMs", "wasmMs")}

    rows = [without_native(g) for g in report["games"]]
    for row in rows:
        if "expressions" in row:
            row["expressions"] = without_native(row["expressions"])
    return dict(report, games=rows)
