package adapter

import (
	"archive/zip"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"strings"
)

// Scene keeps the XGo slot numbers independent from the startup order.
type Scene struct {
	Costumes [][]string
	Order    []int
	Monitors [][2]string
}

// SPX v4.0.4 sinksInTargetOrder visits sprites from front to back,
// then any unlisted targets, then the stage. A z-order may also contain
// non-sprite entries (e.g. monitors).
func targetOrder(names []string, z []any) []int {
	ids := make(map[string]int, len(names))
	for i, name := range names {
		ids[name] = i
	}
	order := make([]int, 0, len(names))
	appendSprite := func(name string) {
		if i, ok := ids[name]; ok {
			order = append(order, i)
			delete(ids, name)
		}
	}
	for i := len(z) - 1; i >= 0; i-- {
		if name, ok := z[i].(string); ok {
			appendSprite(name)
		}
	}
	for _, n := range names {
		appendSprite(n)
	}
	return order
}

// ReadScene reads only index.json entries from the archive.
func ReadScene(xbp string, names []string) (*Scene, error) {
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

	return ReadSceneIndexes(names, func(name string, limit int64) ([]byte, error) {
		f := indexes[name]
		if f == nil || !f.Mode().IsRegular() {
			return nil, fmt.Errorf("missing regular file %q", name)
		}
		if f.UncompressedSize64 > uint64(limit) {
			return nil, fmt.Errorf("index %q exceeds size limit", name)
		}
		r, err := f.Open()
		if err != nil {
			return nil, err
		}
		defer r.Close()
		return io.ReadAll(io.LimitReader(r, limit+1))
	})
}

// ReadSceneIndexes shares the sprite ordering and costume layout between the
// native archive reader and the browser's in-memory project.
func ReadSceneIndexes(names []string, read func(string, int64) ([]byte, error)) (*Scene, error) {
	paths := make([]string, len(names)+1)
	paths[0] = "assets/index.json"
	for i, name := range names {
		if !fs.ValidPath(name) || name == "." || strings.ContainsAny(name, "/\\:\x00") {
			return nil, fmt.Errorf("invalid sprite name %q", name)
		}
		paths[i+1] = "assets/sprites/" + name + "/index.json"
	}

	remaining := int64(128 << 20)
	result := &Scene{Costumes: make([][]string, len(paths))}
	for i, name := range paths {
		limit := min(remaining, 2<<20)
		data, err := read(name, limit)
		if err != nil {
			return nil, err
		}
		if int64(len(data)) > limit {
			return nil, fmt.Errorf("index %q exceeds size limit", name)
		}
		remaining -= int64(len(data))

		var index struct {
			ZOrder              []any
			Backdrops, Costumes []struct{ Name string }
		}
		if err := json.Unmarshal(data, &index); err != nil {
			return nil, fmt.Errorf("index %q: %w", name, err)
		}
		items := index.Costumes
		if i == 0 {
			items = index.Backdrops
			result.Order = targetOrder(names, index.ZOrder)
			seen := make(map[[2]string]bool)
			for _, entry := range index.ZOrder {
				shape, _ := entry.(map[string]any)
				if shape["type"] != "monitor" && shape["type"] != "stageMonitor" {
					continue
				}
				target, _ := shape["target"].(string)
				name, _ := shape["val"].(string)
				key := [2]string{target, strings.TrimPrefix(name, "getVar:")}
				if key[1] != "" && !seen[key] {
					seen[key] = true
					result.Monitors = append(result.Monitors, key)
				}
			}
		}
		result.Costumes[i] = make([]string, len(items))
		for j, item := range items {
			result.Costumes[i][j] = item.Name
		}
	}
	return result, nil
}
