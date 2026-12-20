package adapter

// Prepare builds the fixed SPX APIs while the player fetches the project.
// No game script or sprite metadata is needed or retained for this step.
func Prepare(host []byte) (func([]byte, []string, *Scene) ([]byte, error), error) {
	build, err := guestEngine().PrepareGuest(host, spxPath, spxPath+"/pkg/scratchcompat")
	if err != nil {
		return nil, err
	}
	return func(src []byte, names []string, scene *Scene) ([]byte, error) {
		return compile(build, src, names, scene)
	}, nil
}
