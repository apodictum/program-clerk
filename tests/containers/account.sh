#!/usr/bin/env bash
# One signed-in session against the real server: the plugin installed from a commit of this
# checkout, its key option set from ~/.config/program-clerk-test/key through stdin, and the session
# signed in with ~/.config/program-clerk-test/claude-token. It works in the throwaway project
# pc-test-sandbox and writes there: a lease while it runs, and the project's session record.
#
#   tests/containers/account.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)

set -euo pipefail

dir="$HOME/.config/program-clerk-test"
test -r "$dir/key" || { echo "no key at $dir/key" >&2; exit 1; }
test -r "$dir/claude-token" || { echo "no token at $dir/claude-token" >&2; exit 1; }
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
docker run --rm -i --label program-clerk.test=1 --name "pc-test-account-$$" \
  --env-file <(printf 'CLAUDE_CODE_OAUTH_TOKEN=%s\n' "$(cat "$dir/claude-token")") \
  -v "$repo:/src:ro" -e REF="$ref" \
  pc-test-claude node /src/tests/containers/in-account.mjs < "$dir/key"
