"""Add a compiled-module input to the pinned SPX web runner."""


def patch_runtime(code):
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
