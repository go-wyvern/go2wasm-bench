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
    if (bench.get("protocol") != "paired-workers-v1" or bench.get("runs") != 3
            or bench["runs"] != report["runs"] or not bench["browser"].startswith("Chrome ")
            or any(bench[k] != report[k] for k in ("go2wasm", "ixgo", "spx"))
            or not all(re.fullmatch("[a-f0-9]{64}", bench[k])
                       for k in ("compilerSHA256", "ixcompilerSHA256"))):
        raise ValueError("incompatible browser benchmark")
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
        if "ixgoMs" in row or "wasmMs" in row:
            metrics.update(("ixgoMs", "wasmMs"))
        if len(samples) != bench["runs"] or any(set(s) != metrics for s in samples):
            raise ValueError("incomplete browser measurements")
        for s in samples:
            if (not all(type(v) in (float, int) and math.isfinite(v) and v > 0 for v in s.values())
                    or any(s.get(k + "Ms", 0) > s[k + "TotalMs"] for k in ("ixgo", "wasm"))):
                raise ValueError("invalid build duration")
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
