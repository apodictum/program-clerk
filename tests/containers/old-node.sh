#!/usr/bin/env bash
# What a session's start says on a machine whose Node.js is too old, or that has no git: the working
# tree's hooks in the official Node.js images, with no network, no key, and no account. Each agent takes
# an answer of its own form, and Claude Code, Codex, and OpenCode show the person a text of it.
#
#   tests/containers/old-node.sh

set -uo pipefail

repo=$(cd "$(dirname "$0")/../.." && pwd)
payload='{"session_id":"aaaa1111-0000-4000-8000-000000000000","cwd":"/tmp/demo","source":"startup"}'
failed=0

line='\[pc\] Node\.js [0-9.]+ runs Program Clerk'
screen='Node\.js here is too old\. Install version [0-9]+ or later'
# An agent, as its hooks file names it, and the opening of the answer it takes.
forms=(
  "claude-code	^\{\"systemMessage\":\"Program Clerk: $screen.*\"additionalContext\":\"$line"
  "codex	^\{\"systemMessage\":\"Program Clerk: $screen.*\"additionalContext\":\"$line"
  "opencode	^\{\"context\":\"$line.*\"screen\":\"$screen"
  "opencode-1	^\{\"context\":\"$line.*\"screen\":\"$screen"
  "devin	^\{\"hookSpecificOutput\":\{\"hookEventName\":\"SessionStart\",\"additionalContext\":\"$line"
  "goose	^\{\"banner\":\"$line"
  "copilot	^\{\"additionalContext\":\"$line"
  "agent-plugins	^\{\"additional_context\":\"$line"
  "antigravity	^\{\"injectSteps\":\[\{\"systemMessage\":\{\"systemMessage\":\"$line"
)

# start <image> <hook> <environment> [<agent>...]: the hook's output in a checkout, a line an agent, each
# after the agent's name. git is absent from slim images.
start() {
  local image=$1 hook=$2 environment=$3
  shift 3
  docker run --rm --init --network none --label program-clerk.test=1 -v "$repo:/src:ro" "$image" sh -c "
    mkdir -p /tmp/demo/.git && cd /tmp/demo &&
    printf '[remote \"origin\"]\n\turl = https://github.com/example/demo.git\n' > .git/config &&
    for agent in ${*:-claude-code}; do
      printf '%s\t' \$agent
      echo '$payload' | env XDG_STATE_HOME=/tmp/s-\$agent XDG_CACHE_HOME=/tmp/c-\$agent $environment \\
        node /src/plugins/program-clerk/scripts/hooks/$hook.mjs --harness=\$agent 2>&1 | tr '\n' ' '
      echo
    done"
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
  out=$(start "node:$version-slim" brief '' "${forms[@]%%$'\t'*}")
  for form in "${forms[@]}"; do
    agent=${form%%$'\t'*}
    said=$(sed -n "s/^$agent\t//p" <<< "$out")
    check "Node.js $version is named as too old in $agent" "${form#*$'\t'}" "$said"
  done
done
out=$(start node:22-slim brief '')
check 'Node.js 22 is not' 'has no key' "$out"
grep -q 'or later' <<< "$out" && echo "FAILED: Node.js 22 is named as too old" && failed=1
check 'a missing git is named' "git is not on this machine's PATH" \
  "$(start node:22-slim lease-claim 'PROGRAM_CLERK_KEY=none PROGRAM_CLERK_URL=http://127.0.0.1:9')"
exit $failed
