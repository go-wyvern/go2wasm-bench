// Resource origins for the SPX web runner.
//
// The Godot engine (engine.wasm, ~33MB) and the SPX Host (ispx.wasm, ~50MB)
// are far too large for a mini-program code package, so they are served from a
// CDN. The runner page is deployed next to them; game archives are served from
// <engineBase>games/<gameId>.zip.
//
// Keep this in sync with runnerBase in app/config.js. engineBase must end with
// '/', because the runner concatenates it with the asset file names directly.
window.GO2WASM_CDN = {
  // Empty means the runner's current origin. Set this only when engine files
  // are hosted on a different origin.
  engineBase: '',
}
