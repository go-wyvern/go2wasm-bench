#!/usr/bin/env python3
import json
import pathlib
import sys
import zipfile

archive = pathlib.Path(sys.argv[1])
destination = pathlib.Path(sys.argv[2]).resolve()
files = {}
storage = destination / 'files'
storage.mkdir(parents=True, exist_ok=True)
with zipfile.ZipFile(archive) as source:
    for info in source.infolist():
        name = info.filename
        if name.endswith('/') or not name.startswith('assets/'):
            continue
        # Keep the logical SPX path as the map key, but use an ASCII-only
        # package path. This avoids package-file lookup differences in the
        # DevTools runtime for Unicode directory names.
        target = storage / f'{len(files):04d}.bin'
        target.write_bytes(source.read(info))
        files[name] = f'files/{target.name}'
(destination / 'files.json').write_text(json.dumps(files, ensure_ascii=False), encoding='utf-8')
