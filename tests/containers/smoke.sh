#!/usr/bin/env bash
# The stage that needs no account: the plugin installed from a commit of this checkout, a Claude Code
# session with no sign-in, and a stand-in API whose requests show which hooks ran; then a session with
# no key, which shows its one line. The service's name points at the container itself, so nothing
# reaches the real one.
#
#   tests/containers/smoke.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)

set -euo pipefail

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
docker run --rm --label program-clerk.test=1 --name "pc-test-smoke-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  -v "$repo:/src:ro" -e REF="$ref" \
  pc-test-claude node /src/tests/containers/in-smoke.mjs
