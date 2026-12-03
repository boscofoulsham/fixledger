#!/bin/sh
# Runs the scripted demo. Uses the fixledger on PATH if there is one, otherwise the repo copy.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
if command -v fixledger >/dev/null 2>&1; then
  exec fixledger demo "$@"
fi
exec node "$here/../bin/fixledger.js" demo "$@"
