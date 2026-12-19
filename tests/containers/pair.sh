#!/usr/bin/env bash
# `/pc pair` in Claude Code on a stand-in API: the listener takes the Keys page's hand-over after its
# session has ended, then a session over SSH shows the address, and one finishes with the code typed
# back. It spends the usage of the sign-in in ~/.config/program-clerk-test/claude-token.
#
#   tests/containers/pair.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)

set -euo pipefail

token="$HOME/.config/program-clerk-test/claude-token"
test -r "$token" || { echo "no token at $token" >&2; exit 1; }
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
docker run --rm --init --label program-clerk.test=1 --name "pc-test-pair-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  --env-file <(printf 'CLAUDE_CODE_OAUTH_TOKEN=%s\n' "$(cat "$token")") \
  -v "$repo:/src:ro" -e REF="$ref" \
  pc-test-claude node /src/tests/containers/in-pair.mjs
