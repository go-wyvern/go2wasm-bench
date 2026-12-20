package adapter

import "errors"

var ErrUnpreparedSDK = errors.New("this SDK has no dependency preparation API")

type Compiler func(*Project, *Scene) ([]byte, error)

// Prepare prepares the fixed SPX APIs without any game scripts or metadata.
// Each benchmark sample owns a new compiler. Live sessions may prepare the
// dependencies once and build successive guests against that snapshot.
func Prepare(host []byte, session bool) (Compiler, error) {
	engine := any(guestEngine())
	imports := []string{spxPath, spxPath + "/pkg/scratchcompat"}
	if session {
		if p, ok := engine.(interface {
			PrepareGuests([]byte, ...string) (func(map[string][]byte) ([]byte, error), error)
		}); ok {
			build, err := p.PrepareGuests(host, imports...)
			if err != nil {
				return nil, err
			}
			return func(project *Project, scene *Scene) ([]byte, error) {
				return compile(build, project, scene)
			}, nil
		}
	}
	// The benchmark also builds older revisions. PrepareGuest is single-use.
	preparer, ok := engine.(interface {
		PrepareGuest([]byte, ...string) (func(map[string][]byte) ([]byte, error), error)
	})
	if !ok {
		return nil, ErrUnpreparedSDK
	}
	build, err := preparer.PrepareGuest(host, imports...)
	if err != nil {
		return nil, err
	}
	return func(project *Project, scene *Scene) ([]byte, error) {
		if build == nil {
			build, err = preparer.PrepareGuest(host, imports...)
			if err != nil {
				return nil, err
			}
		}
		next := build
		build = nil
		return compile(next, project, scene)
	}, nil
}
