#!/usr/bin/env bash
# Every stage that costs nothing, each on a stand-in model with no sign-in, and on the latest release of its
# agent: an agent's update that breaks the plugin shows here. Several run at a time. Each prints a line as it
# ends, and one that fails prints the end of its output.
#
#   tests/containers/free.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#   LANES=<n> runs n at a time, 4 by default.

set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
ref=${1:-HEAD}
lanes=${LANES:-4}
# Above the longest, which took nine minutes.
cap_s=1500
# The longest first, which fills the lanes evenly.
stages=(
  'opencode.sh reflect'
  'opencode.sh sessions'
  'opencode.sh sweep'
  'goose.sh sessions'
  'goose.sh reflect'
  'copilot.sh questions'
  'sessions.sh'
  'copilot.sh sessions'
  'codex.sh sessions'
  'agy.sh sessions'
  'agy.sh limits'
  'agy.sh reflect'
  'codex.sh limits'
  'codex.sh routes'
  'old-node.sh'
  'agy.sh sweep'
  'goose.sh sweep'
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

# run <script> [<stage>]
run() {
  local name=${1%.sh}${2:+ $2} log=$logs/${1%.sh}${2:+-$2}.txt started=$SECONDS code=0
  STAGE=${2:-} timeout "$cap_s" "$here/$1" "$ref" > "$log" 2>&1 < /dev/null 8>&- || code=$?
  local took="$((SECONDS - started)) s"
  if ((code == 0)); then
    echo "ok: $name, $took"
    return
  fi
  printf '%s\n' "FAILED: $name, exit $code, $took, whole in $log" \
    "$( { grep -E 'NOT OK|FAILED' "$log" | head -n 10; tail -n 5 "$log"; } | cut -c1-200 | sed 's/^/    /')"
  return 1
}

failed=0
if ! "$here/build.sh" base claude agy codex copilot > "$logs/build.txt" 2>&1 < /dev/null 8>&-; then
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
  # shellcheck disable=SC2086 # a script and its stage
  run $stage &
done
while ((running-- > 0)); do settle; done

echo "== $passed of ${#stages[@]} stages passed"
((failed == 0))
