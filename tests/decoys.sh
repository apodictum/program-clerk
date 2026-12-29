#!/usr/bin/env bash
# The test suite in a home whose key, commands, and git settings are decoys, with a temp folder of its own, as
# if an agent ran it in a session of its own. It fails when a test starts one of the commands or the stand-ins
# that helpers.mjs puts before them, looks for a file in the home, or leaves one in the temp folder: a test
# gives a stub and names a folder of its own. It fails too when a test sees the agent's variables or its process.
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

# Every name in the plugin's code that a variable could have, so a new agent's is among them. A constant's does
# no harm.
for name in $(grep -rhoE '\b[A-Z][A-Z0-9]*(_[A-Z0-9]+)+\b' "$repo/plugins/program-clerk/scripts" | sort -u); do
  if [[ $name != GIT_* ]]; then export "$name=$home/decoy"; fi
done
# under <command line> <command...>: runs the command below a process that `ps` shows by that line.
cat > "$work/under" << 'END'
#!/usr/bin/env bash
line=$1
shift
(exec -a "$line" bash -c '"$@"; exit' _ "$@")
END
chmod +x "$work/under"
# The agents that the plugin looks for above its hooks, each started to ask no one.
agents=("$work/under" 'copilot --allow-all-tools' "$work/under" 'agy --dangerously-skip-permissions'
  "$work/under" 'kiro-cli chat --trust-all-tools')

cd "$repo"
code=0
HOME=$home DECOY_HOME=$home TMPDIR=$temp PATH=$bin:$PATH STARTED_LOG=$started \
  NODE_OPTIONS="--import=file://$repo/tests/watch-home.mjs" "${agents[@]}" node_modules/.bin/tape6 --flags F || code=$?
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
