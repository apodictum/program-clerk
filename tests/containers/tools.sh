#!/usr/bin/env bash
# The plugin's MCP tools on a stand-in MCP server in the container: the plugin installed from a commit
# of this checkout, its key file saved, and one Claude Code session that calls a tool twice while the
# key is renewed between the calls. It shows whether the tools read a key saved mid-session, by the
# retry Claude Code makes after a refused call. It signs in with the token in
# ~/.config/program-clerk-test/claude-token and spends that subscription's usage; nothing reaches the
# real service.
#
#   tests/containers/tools.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)

set -euo pipefail

token="$HOME/.config/program-clerk-test/claude-token"
test -r "$token" || { echo "no token at $token" >&2; exit 1; }
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
docker run --rm --label program-clerk.test=1 --name "pc-test-tools-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  --env-file <(printf 'CLAUDE_CODE_OAUTH_TOKEN=%s\n' "$(cat "$token")") \
  -v "$repo:/src:ro" -e REF="$ref" \
  pc-test-claude node /src/tests/containers/in-tools.mjs
