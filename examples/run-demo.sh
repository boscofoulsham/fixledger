#!/bin/sh
# Runs the scripted demo with the copy of fixledger in this repository (so the demo always matches
# the code next to it). Falls back to a fixledger on PATH only if the repo copy is missing.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
if [ -f "$here/../bin/fixledger.js" ]; then
  exec node "$here/../bin/fixledger.js" demo "$@"
fi
exec fixledger demo "$@"
