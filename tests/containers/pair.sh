#!/usr/bin/env bash
# `/pc pair` in signed-in Claude Code sessions on a stand-in API: the plugin installed from a commit of
# this checkout, a session with a display and a stand-in browser, whose listener must take the Keys
# page's hand-over after the session has ended, then a session over SSH that shows the address and
# one that finishes the pairing with the code typed back. It signs in with the token in
# ~/.config/program-clerk-test/claude-token and spends that subscription's usage; nothing reaches the
# real service.
#
#   tests/containers/pair.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)

set -euo pipefail

token="$HOME/.config/program-clerk-test/claude-token"
test -r "$token" || { echo "no token at $token" >&2; exit 1; }
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
docker run --rm --label program-clerk.test=1 --name "pc-test-pair-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  --env-file <(printf 'CLAUDE_CODE_OAUTH_TOKEN=%s\n' "$(cat "$token")") \
  -v "$repo:/src:ro" -e REF="$ref" \
  pc-test-claude node /src/tests/containers/in-pair.mjs
