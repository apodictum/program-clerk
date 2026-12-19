#!/usr/bin/env bash
# What a session's start says on a machine whose Node.js is too old, or that has no git: the working
# tree's hooks in the official Node.js images, with no network, no key, and no account.
#
#   tests/containers/old-node.sh

set -uo pipefail

repo=$(cd "$(dirname "$0")/../.." && pwd)
payload='{"session_id":"aaaa1111-0000-4000-8000-000000000000","cwd":"/tmp/demo","source":"startup"}'
failed=0

# start <image> <hook> <environment>: the hook's output in a checkout, git absent from slim images.
start() {
  docker run --rm --init --network none --label program-clerk.test=1 -v "$repo:/src:ro" "$1" sh -c "
    mkdir -p /tmp/demo/.git && cd /tmp/demo &&
    printf '[remote \"origin\"]\n\turl = https://github.com/example/demo.git\n' > .git/config &&
    echo '$payload' | env XDG_STATE_HOME=/tmp/s XDG_CACHE_HOME=/tmp/c $3 \
      node /src/plugins/program-clerk/scripts/hooks/$2.mjs 2>&1"
}

check() {
  if grep -qE "$2" <<< "$3"; then
    echo "ok: $1"
  else
    echo "FAILED: $1: $3"
    failed=1
  fi
}

for version in 12 14 16 18 20; do
  check "Node.js $version is named as too old" "Node\.js $version\.[0-9.]+ runs Program Clerk" \
    "$(start "node:$version-slim" brief '')"
done
out=$(start node:22-slim brief '')
check 'Node.js 22 is not' 'has no key' "$out"
grep -q 'or later' <<< "$out" && echo "FAILED: Node.js 22 is named as too old" && failed=1
check 'a missing git is named' "git is not on this machine's PATH" \
  "$(start node:22-slim lease-claim 'PROGRAM_CLERK_KEY=none PROGRAM_CLERK_URL=http://127.0.0.1:9')"
exit $failed
