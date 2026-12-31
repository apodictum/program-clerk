#!/usr/bin/env bash
# Every stage that costs nothing, each on a stand-in model with no sign-in, and on the latest release of its
# agent: an agent's update that breaks the plugin shows here. Several run at a time. Each prints a line as it
# ends, and one that fails prints the end of its output.
#
#   tests/containers/free.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#   LANES=<n> runs n at a time, 8 by default: the stages mostly wait.

set -uo pipefail

# What has a stage run on a real model, or changes what it does: the caller's terminal can export them.
unset SIGNED MODEL PROMPT NOTES LONG REJECTED

here=$(cd "$(dirname "$0")" && pwd)
ref=${1:-HEAD}
lanes=${LANES:-8}
# Above the longest, which took over five minutes.
cap_s=1500
# A script, its stage, and one version of OpenCode. The longest first, which fills the lanes evenly.
stages=(
  'opencode.sh reflect 1'
  'opencode.sh sessions 1'
  'goose.sh sessions'
  'opencode.sh reflect 2'
  'goose.sh reflect'
  'copilot.sh questions'
  'sessions.sh'
  'copilot.sh sessions'
  'vscode.sh'
  'agy.sh sessions'
  'opencode.sh sessions 2'
  'codex.sh sessions'
  'opencode.sh screen 1'
  'opencode.sh screen 2'
  'grok.sh sessions'
  'grok.sh reflect'
  'agy.sh limits'
  'opencode.sh sweep 1'
  'agy.sh reflect'
  'codex.sh limits'
  'codex.sh routes'
  'opencode.sh sweep 2'
  'goose.sh sweep'
  'grok.sh sweep'
  'old-node.sh'
  'agy.sh sweep'
  'smoke.sh'
)

logs=${XDG_CACHE_HOME:-$HOME/.cache}/program-clerk/free-stages
mkdir -p "$logs"
exec 8> "$logs/.lock"
if ! flock -n 8; then
  echo "another run of $(basename "$0") is not done"
  exit 1
fi
rm -f "$logs"/*.txt
# A job is a shell that waits for its stage, so the stage is what to stop.
stop() {
  local job
  for job in $(jobs -p); do pkill -TERM -P "$job"; done
  wait
}
trap stop EXIT

# run <script> [<stage> [<version>]]
run() {
  local name=${1%.sh}${2:+ $2}${3:+ $3} log=$logs/${1%.sh}${2:+-$2}${3:+-$3}.txt started=$SECONDS code=0
  STAGE=${2:-} VERSIONS=${3:-} timeout "$cap_s" "$here/$1" "$ref" > "$log" 2>&1 < /dev/null 8>&- || code=$?
  local took="$((SECONDS - started)) s"
  if ((code == 0)); then
    echo "ok: $name, $took"
    return
  fi
  printf '%s\n' "FAILED: $name, exit $code, $took, whole in $log" \
    "$( { grep -E 'NOT OK|FAILED' "$log" | head -n 10; tail -n 5 "$log"; } | cut -c1-200 | sed 's/^/    /')"
  return 1
}

echo "Tests of the Program Clerk plugin in each agent's latest release, on a stand-in model:"
echo "${#stages[@]} stages, $lanes at a time, each listed when it ends"
failed=0
if ! "$here/build.sh" base claude agy codex copilot vscode > "$logs/build.txt" 2>&1 < /dev/null 8>&-; then
  echo "FAILED: the images, whole in $logs/build.txt: the stages go on in the ones that are here"
  failed=1
fi

passed=0
running=0
settle() {
  if wait -n; then ((++passed)); else ((++failed)); fi
}
for stage in "${stages[@]}"; do
  if ((running == lanes)); then settle; else ((++running)); fi
  # shellcheck disable=SC2086 # a script, its stage, and a version
  run $stage &
done
while ((running-- > 0)); do settle; done

echo "== $passed of ${#stages[@]} stages passed in $((SECONDS / 60)) min $((SECONDS % 60)) s"
((failed == 0))
