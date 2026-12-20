package adapter

import "errors"

var ErrUnpreparedSDK = errors.New("this SDK has no dependency preparation API")

// Prepare builds the fixed SPX APIs while the player fetches the project.
// No game script or sprite metadata is needed or retained for this step.
func Prepare(host []byte) (func([]byte, []string, *Scene) ([]byte, error), error) {
	// Older SDKs can still run the paired browser benchmark via Compile.
	preparer, ok := any(guestEngine()).(interface {
		PrepareGuest([]byte, ...string) (func(map[string][]byte) ([]byte, error), error)
	})
	if !ok {
		return nil, ErrUnpreparedSDK
	}
	build, err := preparer.PrepareGuest(host, spxPath, spxPath+"/pkg/scratchcompat")
	if err != nil {
		return nil, err
	}
	return func(src []byte, names []string, scene *Scene) ([]byte, error) {
		return compile(build, src, names, scene)
	}, nil
}
