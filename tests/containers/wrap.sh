#!/usr/bin/env bash
# /pickup, a small piece of work with /wrap, and /pickup again, its sign-in from
# ~/.config/program-clerk-test/claude-token. On the real server, with the key in
# ~/.config/program-clerk-test/key, it leaves the wrap's log, its line, the baseline note, and the
# session records in the throwaway project pc-test-sandbox. --stand-in runs it on a stand-in API that
# keeps the wrap's writes, and checks that commands outside the wrap's rules are refused.
#
#   tests/containers/wrap.sh [--stand-in] [<commit> | --tree]   (HEAD by default; --tree installs the working tree)

set -euo pipefail

stand_in=0
if [[ ${1:-} == --stand-in ]]; then
  stand_in=1
  shift
fi
dir="$HOME/.config/program-clerk-test"
test -r "$dir/claude-token" || { echo "no token at $dir/claude-token" >&2; exit 1; }
key=/dev/null
host=()
if [[ $stand_in == 0 ]]; then
  key="$dir/key"
  test -r "$key" || { echo "no key at $key" >&2; exit 1; }
else
  host=(--add-host api.programclerk.dev:127.0.0.1)
fi
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
docker run --rm --init -i --label program-clerk.test=1 --name "pc-test-wrap-$$" "${host[@]}" \
  --env-file <(printf 'CLAUDE_CODE_OAUTH_TOKEN=%s\n' "$(cat "$dir/claude-token")") \
  -v "$repo:/src:ro" -e REF="$ref" -e STAND_IN="$stand_in" \
  pc-test-claude node /src/tests/containers/in-wrap.mjs < "$key"
