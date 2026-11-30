#!/usr/bin/env bash
# The stage that needs no account: the plugin installed from a commit of this checkout, a Claude Code
# session with no sign-in, and a stand-in API whose requests show which hooks ran. The service's name
# points at the container itself, so nothing reaches the real one.
#
#   tests/containers/smoke.sh [<commit>]   (HEAD by default; uncommitted work is left out)

set -euo pipefail

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
ref=$(git -C "$repo" rev-parse --verify "${1:-HEAD}^{commit}")
docker run --rm --label program-clerk.test=1 --name "pc-test-smoke-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  -v "$repo:/src:ro" -e REF="$ref" \
  pc-test-claude node /src/tests/containers/in-smoke.mjs
