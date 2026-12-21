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

// Adapted from SPX v4.0.4 pkg/ispx/filesystem.go for in-memory Web projects.
package main

import (
	"io"
	"io/fs"
	"path"
	"strings"

	spxfs "github.com/goplus/spx/v4/fs"
)

// Godot owns binary assets. SPX reads JSON lazily and uses the same prefix
// to find images and sound files in Godot's project filesystem.
func mountResources(files fs.FS) {
	spxfs.RegisterSchema("", func(prefix string) (spxfs.Dir, error) {
		return &resourceDir{files: files, prefix: prefix}, nil
	})
}

type resourceDir struct {
	files  fs.FS
	prefix string
}

func (d *resourceDir) Open(name string) (io.ReadCloser, error) {
	if err := d.ValidateResourcePath(name); err != nil {
		return nil, err
	}
	return d.files.Open(path.Join(d.prefix, name))
}

func (d *resourceDir) ReadDir(name string) ([]spxfs.DirEntry, error) {
	if err := d.ValidateResourcePath(name); err != nil {
		return nil, err
	}
	entries, err := fs.ReadDir(d.files, path.Join(d.prefix, name))
	if err != nil {
		return nil, err
	}
	return spxfs.DirEntriesFromFS(entries), nil
}

func (*resourceDir) ValidateResourcePath(name string) error {
	if spxfs.IsAbsResourcePath(name) || strings.ContainsRune(name, 0) || !fs.ValidPath(path.Clean(name)) {
		return &fs.PathError{Op: "validate", Path: name, Err: fs.ErrInvalid}
	}
	return nil
}

func (d *resourceDir) GetPath() string            { return d.prefix }
func (*resourceDir) AllowsLiteralResPrefix() bool { return true }
func (*resourceDir) Close() error                 { return nil }
