#!/bin/sh
# Add the source-capable ispx and Worker scripts to an existing player.
set -eu
exec sh "$(dirname "$0")/../runner/build.sh" "${1:?pass the installed play directory}" --full
