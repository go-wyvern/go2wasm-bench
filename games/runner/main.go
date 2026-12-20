//go:build js && wasm

/*
 * Copyright (c) 2021 The XGo Authors (xgo.dev). All rights reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// Adapted from SPX v4.0.4 pkg/ispx/bridge_js.go. The Godot lifecycle and
// input session API are unchanged. An existing game.wasm takes priority over the project sources.
package main

import (
	"cmp"
	"encoding/json"
	"errors"
	goflag "flag"
	"fmt"
	"sync/atomic"
	"syscall/js"
	"testing/fstest"

	"github.com/goplus/spx/v4"
	"github.com/goplus/spx/v4/internal/engine"
)

func main() {
	if compilerMode() {
		return
	}
	registerJSFunc("ispx_build", ispxBuild)
	registerJSFunc("ispx_start", ispxStart)
	registerJSFunc("ispx_stop", ispxStop)
	registerJSFunc("ispx_input_recording_finish", func([]js.Value) any {
		text, err := spx.FinishInputRecordingJSON()
		if err != nil {
			return err
		}
		data := js.Global().Get("Uint8Array").New(len(text))
		js.CopyBytesToJS(data, []byte(text))
		return data
	})
	registerJSFunc("ispx_input_session_status", func([]js.Value) any {
		return inputSessionStatusToJS(spx.GetInputSessionStatus())
	})
	waitForExit()
}

// GameRunner expects errors as return values, including for a bad module.
func registerJSFunc(name string, fn func([]js.Value) any) {
	js.Global().Set(name, js.FuncOf(func(_ js.Value, args []js.Value) (result any) {
		defer func() {
			if p := recover(); p != nil {
				result = js.Global().Get("Error").New(fmt.Sprintf("%s: %v", name, p))
			}
		}()
		result = fn(args)
		if err, ok := result.(error); ok {
			return js.Global().Get("Error").New(err.Error())
		}
		return result
	}))
}

// The release runner forwards only JSON and SPX files to ispx_build. The JSON
// envelope carries the original module bytes without changing game.js.
func guestFiles(input js.Value) (fstest.MapFS, []byte, []byte, error) {
	files := make(fstest.MapFS)
	var host, wasm, envelope []byte
	keys := jsTypeObject.Call("keys", input)
	for i := range keys.Length() {
		name := keys.Index(i).String()
		data, ok := copyBytesFromJS(input.Get(name))
		if !ok {
			return nil, nil, nil, fmt.Errorf("unsupported file value type for %q", name)
		}
		switch name {
		case "host.wasm":
			host = data
		case "game.wasm":
			wasm = data
		case "go2wasm.json":
			envelope = data
		default:
			files[name] = &fstest.MapFile{Data: data}
		}
	}
	if wasm == nil && envelope != nil {
		var pair struct {
			Host  []byte `json:"host"`
			Guest []byte `json:"guest"`
		}
		if err := json.Unmarshal(envelope, &pair); err != nil {
			return nil, nil, nil, fmt.Errorf("go2wasm.json: %w", err)
		}
		if host == nil {
			host = pair.Host
		}
		wasm = pair.Guest
	}
	if wasm == nil {
		var err error
		wasm, err = compileSources(files)
		if err != nil {
			return nil, nil, nil, err
		}
	}
	if len(wasm) == 0 {
		return nil, nil, nil, errors.New("empty game.wasm")
	}
	return files, host, wasm, nil
}

var guestReady bool
var guestRunning atomic.Bool

func ispxBuild(args []js.Value) any {
	if len(args) == 0 || !hasJSObjectTag(args[0]) {
		return errors.New("expected project files")
	}
	// Never block this JS callback waiting for Godot to deliver another frame.
	if guestRunning.Load() {
		return errors.New("stop the running game before rebuilding")
	}
	files, host, wasm, err := guestFiles(args[0])
	if err != nil {
		return err
	}
	if guestReady {
		guestReady = false
		closeGuest()
	}
	if !acceptsHost(host) {
		return errors.New("incompatible host.wasm")
	}
	if err := buildGuest(wasm); err != nil {
		return fmt.Errorf("build guest: %w", err)
	}
	mountResources(files)
	guestReady = true
	return nil
}

func ispxStart(args []js.Value) any {
	if !guestReady {
		return errors.New("ispx: build the game before starting")
	}
	preparation, err := prepareInputSessionFromJS(args)
	if err != nil {
		return err
	}
	guestReady = false
	guestRunning.Store(true)
	go func() {
		defer reportRuntimePanic("game")
		defer guestRunning.Store(false)
		defer preparation.Cancel()
		// XGot_Game_Main returns after the SPX engine has unlinked the game.
		defer closeGuest()
		// SPX registers its flags on every project load. Stop and Start share
		// this Go runtime, so give each exclusive run its own flag set.
		previous := goflag.CommandLine
		goflag.CommandLine = goflag.NewFlagSet(previous.Name(), previous.ErrorHandling())
		defer func() { goflag.CommandLine = previous }()
		if err := runGuest(); err != nil {
			reportRuntimeError(err)
		}
	}()
	return nil
}

func ispxStop(_ []js.Value) any {
	if guestRunning.Load() {
		go func() {
			defer reportRuntimePanic("shutdown")
			engine.RequestExit(0)
		}()
	}
	return nil
}

// JavaScript built-in types.
var (
	jsTypeObject      = js.Global().Get("Object")
	jsTypeArrayBuffer = js.Global().Get("ArrayBuffer")
	jsTypeUint8Array  = js.Global().Get("Uint8Array")
)

func prepareInputSessionFromJS(args []js.Value) (spx.InputSessionPreparation, error) {
	if len(args) == 0 || isJSNil(args[0]) {
		return spx.InputSessionPreparation{}, nil
	}
	input := args[0]
	if !hasJSObjectTag(input) {
		return spx.InputSessionPreparation{}, errors.New("input session must be an object")
	}
	mode := input.Get("mode")
	if mode.Type() != js.TypeString {
		return spx.InputSessionPreparation{}, errors.New("input session mode must be a string")
	}
	options, err := inputSessionOptionsFromJS(input)
	if err != nil {
		return spx.InputSessionPreparation{}, err
	}
	switch mode.String() {
	case "record":
		var fps float64
		value := input.Get("fps")
		switch value.Type() {
		case js.TypeNumber:
			fps = value.Float()
		case js.TypeUndefined, js.TypeNull:
		default:
			return spx.InputSessionPreparation{}, errors.New("input recording FPS must be a number")
		}
		return spx.PrepareInputRecording(cmp.Or(fps, 30), options)
	case "replay":
		data, err := replayBytesFromJS(input.Get("data"))
		if err != nil {
			return spx.InputSessionPreparation{}, err
		}
		replay, err := spx.DecodeInputReplay(string(data))
		if err != nil {
			return spx.InputSessionPreparation{}, err
		}
		return spx.PrepareInputReplay(replay, options)
	default:
		return spx.InputSessionPreparation{}, fmt.Errorf("unsupported input session mode %q", mode.String())
	}
}

func inputSessionOptionsFromJS(input js.Value) (spx.InputSessionOptions, error) {
	value := input.Get("captureKey")
	if isJSNil(value) {
		return spx.InputSessionOptions{}, nil
	}
	if value.Type() != js.TypeString {
		return spx.InputSessionOptions{}, errors.New("input session captureKey must be a key name string")
	}
	key := spx.KeyFromString(value.String())
	if key == spx.KeyMax || key == spx.KeyAny {
		return spx.InputSessionOptions{}, fmt.Errorf("unsupported input session captureKey %q", value.String())
	}
	return spx.InputSessionOptions{CaptureKey: key}, nil
}

func inputSessionStatusToJS(status spx.InputSessionStatus) js.Value {
	result := jsTypeObject.New()
	result.Set("mode", string(status.Mode))
	result.Set("phase", string(status.Phase))
	result.Set("completed", status.Completed)
	result.Set("exhausted", status.Exhausted)
	result.Set("currentTick", nil)
	if status.HasCurrentTick {
		result.Set("currentTick", float64(status.CurrentTick))
	}
	result.Set("nextFrame", float64(status.NextFrame))
	result.Set("frameCount", status.FrameCount)
	if status.Error != "" {
		result.Set("error", status.Error)
	}
	return result
}

func replayBytesFromJS(value js.Value) ([]byte, error) {
	if isJSNil(value) {
		return nil, errors.New("missing input replay data")
	}
	if value.Type() == js.TypeString {
		return []byte(value.String()), nil
	}
	if data, ok := copyBytesFromJS(value); ok {
		return data, nil
	}
	return nil, errors.New("expected string, Uint8Array, or ArrayBuffer")
}

func copyBytesFromJS(value js.Value) ([]byte, bool) {
	switch {
	case value.InstanceOf(jsTypeUint8Array):
	case value.InstanceOf(jsTypeArrayBuffer):
		value = jsTypeUint8Array.New(value)
	default:
		return nil, false
	}
	data := make([]byte, value.Get("byteLength").Int())
	js.CopyBytesToGo(data, value)
	return data, true
}

// hasJSObjectTag reports whether Object.prototype.toString returns "[object Object]".
func hasJSObjectTag(v js.Value) bool {
	return jsTypeObject.Get("prototype").Get("toString").Call("call", v).String() == "[object Object]"
}

func isJSNil(value js.Value) bool {
	return value.IsUndefined() || value.IsNull()
}

// reportRuntimePanic must be deferred directly by the asynchronous entry point.
func reportRuntimePanic(operation string) {
	if r := recover(); r != nil {
		if engine.IsAbortThreadError(r) {
			return
		}
		reportRuntimeError(fmt.Errorf("%s exited with panic: %v", operation, r))
	}
}

// reportRuntimeError reports a runtime error to JavaScript and requests a reset.
func reportRuntimeError(err error) {
	js.Global().Get("console").Call("error", err.Error())
	js.Global().Set("ispx_guest_error", true)
	js.Global().Call("gdspx_ext_on_runtime_panic", err.Error())
	js.Global().Call("gdspx_ext_request_reset", 1)
}
