#!/usr/bin/env bash
# The test suite in a home whose key, commands, and git settings are decoys. It fails when a test starts one
# of the commands, or one of the stand-ins that helpers.mjs puts before them: a test gives a stub of its own.
#
#   npm run test:decoys

set -euo pipefail

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
work=$(mktemp -d)
trap 'rm -rf "${work:?}"' EXIT
home=$work/home bin=$work/bin started=$work/started
mkdir -p "$bin" "$home/.config/git" "$home/.local/state/program-clerk"

printf 'pck_decoy0000000000\n' > "$home/.local/state/program-clerk/key"
for name in gh glab gt ssh pre-commit fsmonitor; do
  printf '#!/bin/sh\necho "%s $*" >> "%s"\nexit 1\n' "$name" "$started" > "$bin/$name"
  chmod +x "$bin/$name"
done
printf '[core]\n\thooksPath = %s\n\tfsmonitor = %s\n' "$bin" "$bin/fsmonitor" > "$home/.gitconfig"

echo '*' > "$home/.config/git/ignore"

unset XDG_CACHE_HOME XDG_CONFIG_HOME XDG_DATA_HOME XDG_STATE_HOME
cd "$repo"
code=0
HOME=$home PATH=$bin:$PATH STARTED_LOG=$started node_modules/.bin/tape6 --flags F || code=$?
if [[ -s $started ]]; then
  echo 'A test started a command of the tester, or its stand-in:' >&2
  sort "$started" | uniq -c | sort -rn >&2
  code=1
fi
exit "$code"
