"""Prepare the go2wasm copy of the pinned SPX Web runner."""


def forward_guest(code):
    """Keep the release's buildGame, including its Worker and cancellation paths."""
    condition = """if (path.endsWith(".spx") || path.endsWith('.json')"""
    original = condition + ") {"
    allowed = condition + ' || path === "game.wasm") {'
    # The archived Pages player already includes this change.
    if code.count(original) + code.count(allowed) != 1:
        raise ValueError("Expected the SPX 4.0.4 game.js project filter")
    return code.replace(original, allowed)


def patch_runtime(code):
    code = forward_guest(code)
    # Live builds transfer the same compiled module to the compiler Worker and
    # runner. Instantiate independently so their Go heaps stay isolated. Keep
    # the unmodified streaming path for the standalone release/debug page.
    replacements = [
        ("const logicReady = !this.workerMode && !this.minigameMode",
         "const logicReady = !this.config.wasmModule && !this.workerMode && !this.minigameMode"),
        ("this.onProgress(0.5);\n\n        await profiler.profile('engine.init'",
         "this.onProgress(0.55);\n\n        await profiler.profile('engine.init'"),
    ]
    for old, new in replacements:
        if code.count(old) != 1:
            raise ValueError(f"Unexpected SPX 4.0.4 runner, missing unique {old!r}")
        code = code.replace(old, new)
    return code


def patch_runner(html):
    # Both the player and the capture lab launch this same SPX iframe.
    # Install the application host adapter after GameRunner is defined.
    glue = '<script src="go.wasm.exec.js"></script>'
    game = '<script src="game.js"></script>'
    if html.count(glue) != 1 or html.count(game) != 1:
        raise ValueError("Unexpected SPX 4.0.4 runner scripts")
    return html.replace(glue, "").replace(game, game + '\n\t<script src="native.js"></script>')


if __name__ == "__main__":
    import sys
    from pathlib import Path

    sys.stdout.buffer.write(forward_guest(Path(sys.argv[1]).read_text(encoding="utf-8")).encode())
