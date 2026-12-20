"""Add a compiled-module input to the pinned SPX web runner."""


def patch_runtime(code):
    # Live builds transfer the same compiled module to the compiler Worker and
    # runner. Instantiate independently so their Go heaps stay isolated. Keep
    # the unmodified streaming path for the standalone release/debug page.
    replacements = [
        ("const logicReady = !this.workerMode && !this.minigameMode",
         "const logicReady = !this.config.wasmModule && !this.workerMode && !this.minigameMode"),
        ("} else {\n            const { instance } = await WebAssembly.instantiateStreaming(",
         """} else if (this.config.wasmModule) {
            this.logicWasmInstance = await WebAssembly.instantiate(
                await this.config.wasmModule, this.go.importObject);
        } else {
            const { instance } = await WebAssembly.instantiateStreaming("""),
        ("this.onProgress(0.5);\n\n        await profiler.profile('engine.init'",
         "this.onProgress(0.55);\n\n        await profiler.profile('engine.init'"),
    ]
    for old, new in replacements:
        if code.count(old) != 1:
            raise ValueError(f"Unexpected SPX 4.0.4 runner, missing unique {old!r}")
        code = code.replace(old, new)
    return code
