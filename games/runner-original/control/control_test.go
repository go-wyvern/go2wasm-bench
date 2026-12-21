package control

import (
	"strings"
	"testing"
)

func TestLifecycleAndPanic(t *testing.T) {
	Initialize()
	finished := make(chan error, 1)
	OnDone = func(err error) { finished <- err }
	defer func() { OnDone = nil }()
	started, release := make(chan struct{}), make(chan struct{})
	if err := Start(func() { close(started); <-release }); err != nil {
		t.Fatal(err)
	}
	<-started
	if !Running() {
		t.Fatal("game must remain running while entry waits")
	}
	if err := Start(func() {}); err == nil {
		t.Fatal("concurrent entry accepted")
	}
	close(release)
	if err := <-finished; err != nil || Running() {
		t.Fatalf("completed game: err=%v running=%v", err, Running())
	}
	if err := Start(func() { panic("fixture") }); err != nil {
		t.Fatal(err)
	}
	if err := <-finished; err == nil || !strings.Contains(err.Error(), "fixture") || Running() {
		t.Fatalf("panic cleanup: err=%v running=%v", err, Running())
	}
}
