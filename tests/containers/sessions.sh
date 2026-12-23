#!/usr/bin/env bash
# Whose a checkout is between Claude Code's sessions: after a /clear, beside an idle one and one at work, in
# a worktree and in another clone, and after one is ended, closed, or killed, with a lease per checkout and
# per repository. Also what the screen shows a person with no key, or beside another holder. In its terminal
# interface, on a stand-in API and a stand-in model: no sign-in, at no cost.
#
#   tests/containers/sessions.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)

set -euo pipefail

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
docker run --rm --init --label program-clerk.test=1 --name "pc-test-sessions-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  -v "$repo:/src:ro" -e REF="$ref" \
  pc-test-claude node /src/tests/containers/in-sessions.mjs
