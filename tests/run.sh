#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
TMPDIR=$(mktemp -d)
export TMPDIR
status=0
node --test tests/*.test.js || status=$?
rmdir "$TMPDIR" # fails if a test left something behind
exit "$status"
