#!/usr/bin/env bash
# The signed-in stage on a stand-in API: the plugin installed from a commit of this checkout, and three
# short Claude Code sessions that show the edit gate allow, refuse, and fail open. It signs in with the
# token in ~/.config/program-clerk-test/claude-token and spends that subscription's usage. The
# service's name points at the container itself, so nothing reaches the real one.
#
#   tests/containers/signed.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)

set -euo pipefail

token="$HOME/.config/program-clerk-test/claude-token"
test -r "$token" || { echo "no token at $token" >&2; exit 1; }
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
docker run --rm --label program-clerk.test=1 --name "pc-test-signed-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  --env-file <(printf 'CLAUDE_CODE_OAUTH_TOKEN=%s\n' "$(cat "$token")") \
  -v "$repo:/src:ro" -e REF="$ref" \
  pc-test-claude node /src/tests/containers/in-signed.mjs
