#!/usr/bin/env python3
"""Set Qiniu metadata required by the Brotli wasm runner.

The script changes existing objects with Qiniu's /chgm API. Credentials are
read only from QINIU_ACCESS_KEY and QINIU_SECRET_KEY, never from arguments.

    QINIU_ACCESS_KEY=... QINIU_SECRET_KEY=... \
      python3 set-qiniu-wasm-metadata.py --bucket <bucket>
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import os
import urllib.error
import urllib.request


def qiniu_b64(value: str) -> str:
    return base64.urlsafe_b64encode(value.encode()).decode()


def update(bucket: str, key: str, access_key: str, secret_key: str) -> None:
    entry = qiniu_b64(f"{bucket}:{key}")
    mime = qiniu_b64("application/wasm")
    encoding = qiniu_b64("br")
    path = f"/chgm/{entry}/mime/{mime}/contentEncoding/{encoding}"
    # Qiniu's current `Qiniu` authorization uses the V2 request signature.
    # It covers method, path, Host and Content-Type. Signing only the path
    # produces HTTP 401 BadToken even when the AK/SK pair is valid.
    host = "rs.qiniuapi.com"
    content_type = "application/x-www-form-urlencoded"
    signing_data = (
        f"POST {path}\nHost: {host}\nContent-Type: {content_type}\n\n"
    )
    signature = base64.urlsafe_b64encode(
        hmac.new(secret_key.encode(), signing_data.encode(), hashlib.sha1).digest()
    ).decode()
    request = urllib.request.Request(
        "https://" + host + path,
        method="POST",
        headers={
            "Authorization": f"Qiniu {access_key}:{signature}",
            "Content-Type": content_type,
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            response.read()
            print(f"updated {key} ({response.status})")
    except urllib.error.HTTPError as error:
        body = error.read().decode("utf-8", "replace")
        raise SystemExit(f"Qiniu rejected {key}: HTTP {error.code} {body}") from error


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--bucket", required=True)
    args = parser.parse_args()
    access_key = os.environ.get("QINIU_ACCESS_KEY")
    secret_key = os.environ.get("QINIU_SECRET_KEY")
    if not access_key or not secret_key:
        raise SystemExit(
            "set QINIU_ACCESS_KEY and QINIU_SECRET_KEY in the shell environment"
        )
    for key in ("engine.wasm.br", "ispx.wasm.br"):
        update(args.bucket, key, access_key, secret_key)
    print("Refresh both CDN URLs before testing the mini-program.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
