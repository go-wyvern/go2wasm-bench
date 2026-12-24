#!/usr/bin/env python3
import json
import pathlib
import sys
import zipfile

archive = pathlib.Path(sys.argv[1])
destination = pathlib.Path(sys.argv[2]).resolve()
names = []
with zipfile.ZipFile(archive) as source:
    for info in source.infolist():
        name = info.filename
        if name.endswith('/') or not name.startswith('assets/'):
            continue
        target = (destination / name).resolve()
        if destination not in target.parents:
            raise SystemExit(f'asset archive contains an unsafe path: {name}')
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(source.read(info))
        names.append(name)
(destination / 'files.json').write_text(json.dumps(names, ensure_ascii=False), encoding='utf-8')
