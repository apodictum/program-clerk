#!/usr/bin/env bash
# The stage that needs no account: which hooks run in a Claude Code session with no sign-in, on a
# stand-in API, and the line a session with no key prints.
#
#   tests/containers/smoke.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)

set -euo pipefail

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
docker run --rm --init --label program-clerk.test=1 --name "pc-test-smoke-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  -v "$repo:/src:ro" -e REF="$ref" \
  pc-test-claude node /src/tests/containers/in-smoke.mjs
