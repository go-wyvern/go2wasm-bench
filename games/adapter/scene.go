package adapter

import (
	"archive/zip"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"strings"
)

// CostumeNames returns the stage backdrops followed by each sprite's costumes
// in the supplied registration order. Only index.json entries are read.
func CostumeNames(xbp string, names []string) ([][]string, error) {
	paths := make([]string, len(names)+1)
	paths[0] = "assets/index.json"
	for i, name := range names {
		if !fs.ValidPath(name) || name == "." || strings.ContainsAny(name, "/\\:\x00") {
			return nil, fmt.Errorf("invalid sprite name %q", name)
		}
		paths[i+1] = "assets/sprites/" + name + "/index.json"
	}

	z, err := zip.OpenReader(xbp)
	if z != nil {
		defer z.Close()
	}
	if err != nil {
		return nil, err
	}
	indexes := make(map[string]*zip.File)
	for _, f := range z.File {
		if strings.HasSuffix(f.Name, "/index.json") {
			indexes[f.Name] = f // Last entry wins, matching the script loader.
		}
	}

	remaining := int64(128 << 20)
	result := make([][]string, len(paths))
	for i, name := range paths {
		f := indexes[name]
		if f == nil || !f.Mode().IsRegular() {
			return nil, fmt.Errorf("missing regular file %q", name)
		}
		limit := min(remaining, 2<<20)
		if f.UncompressedSize64 > uint64(limit) {
			return nil, fmt.Errorf("index %q exceeds size limit", name)
		}
		r, err := f.Open()
		if err != nil {
			return nil, err
		}
		data, err := io.ReadAll(io.LimitReader(r, limit+1))
		r.Close()
		if err != nil {
			return nil, err
		}
		if int64(len(data)) > limit {
			return nil, fmt.Errorf("index %q exceeds size limit", name)
		}
		remaining -= int64(len(data))

		var index struct{ Backdrops, Costumes []struct{ Name string } }
		if err := json.Unmarshal(data, &index); err != nil {
			return nil, fmt.Errorf("index %q: %w", name, err)
		}
		items := index.Costumes
		if i == 0 {
			items = index.Backdrops
		}
		result[i] = make([]string, len(items))
		for j, item := range items {
			result[i][j] = item.Name
		}
	}
	return result, nil
}
