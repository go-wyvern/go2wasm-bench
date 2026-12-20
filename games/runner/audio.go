package main

// Keep the engine resource cache separate from SPX's bank of active sounds.
type audioLoader interface {
	CreateAudio() int64
	SetVolume(int64, float64)
	PlayWithAttenuation(int64, string, int64, float64, float64) int64
	Stop(int64)
	DestroyAudio(int64)
}

// The 4.0.4 Web engine caches MP3s on first play and has no load-only API.
// Prime that cache on a private, silent channel. Stop each request before
// yielding, without touching any sprite, game volume or PlayAndWait handle.
func preloadAudio(audio audioLoader, files []string) {
	if len(files) == 0 {
		return
	}
	channel := audio.CreateAudio()
	if channel == 0 {
		return // Playback can still load resources on demand.
	}
	defer audio.DestroyAudio(channel)
	audio.SetVolume(channel, 0)
	seen := make(map[string]bool)
	for _, file := range files {
		if seen[file] {
			continue
		}
		seen[file] = true
		if id := audio.PlayWithAttenuation(channel, file, 0, 0, 0); id != 0 {
			audio.Stop(id)
		}
	}
}
