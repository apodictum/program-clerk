#!/usr/bin/env bash
# The test suite in a home whose key, commands, and git settings are decoys, with a temp folder of its own. It
# fails when a test starts one of the commands or the stand-ins that helpers.mjs puts before them, looks for a
# file in the home, or leaves one in the temp folder: a test gives a stub and names a folder of its own.
#
#   npm run test:decoys

set -euo pipefail

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
work=$(mktemp -d)
trap 'rm -rf "${work:?}"' EXIT
home=$work/home bin=$work/bin started=$work/started temp=$work/temp
mkdir -p "$bin" "$temp" "$home/.config/git" "$home/.local/state/program-clerk"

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
HOME=$home DECOY_HOME=$home TMPDIR=$temp PATH=$bin:$PATH STARTED_LOG=$started \
  NODE_OPTIONS="--import=file://$repo/tests/watch-home.mjs" node_modules/.bin/tape6 --flags F || code=$?
if [[ -s $started ]]; then
  echo "A test started a command of the tester's, or looked in their home:" >&2
  sort "$started" | uniq -c | sort -rn >&2
  code=1
fi
left=$(find "$temp" -mindepth 1 -maxdepth 1)
if [[ -n $left ]]; then
  printf 'A test left in the temp folder:\n%s\n' "$left" >&2
  code=1
fi
exit "$code"
