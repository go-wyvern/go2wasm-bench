// Package control owns one original SPX game's execution in the shared host.
package control

import (
	"errors"
	"flag"
	"fmt"
	"sync"
)

var mu sync.Mutex
var running bool
var entries chan func()

// OnDone runs after the game entry and its engine teardown have returned.
// The host installs it before accepting a guest.
var OnDone func(error)

func Running() bool {
	mu.Lock()
	defer mu.Unlock()
	return running
}

// Initialize starts the execution service from a host entry before guests
// load. The worker survives guest changes; each entry retains its own module
// lifetime while it cooperates with the host through the shared scheduler.
func Initialize() {
	mu.Lock()
	defer mu.Unlock()
	if entries != nil {
		return
	}
	entries = make(chan func(), 1)
	go func() {
		for entry := range entries {
			run(entry)
		}
	}()
}

// Start queues the guest entry. A later host dispatch runs it through the
// persistent service installed by Initialize.
func Start(entry func()) error {
	mu.Lock()
	defer mu.Unlock()
	if entries == nil {
		return errors.New("ispx: execution service is not initialized")
	}
	if running {
		return errors.New("ispx: already running")
	}
	if entry == nil {
		return errors.New("ispx: missing game entry")
	}
	running = true
	entries <- entry
	return nil
}

func run(entry func()) {
	previous := flag.CommandLine
	flag.CommandLine = flag.NewFlagSet(previous.Name(), previous.ErrorHandling())
	defer func() { flag.CommandLine = previous }()
	defer func() {
		var err error
		if p := recover(); p != nil {
			err = fmt.Errorf("game exited with panic: %v", p)
		}
		mu.Lock()
		running = false
		mu.Unlock()
		if OnDone != nil {
			OnDone(err)
		}
	}()
	entry()
}
