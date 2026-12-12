#!/usr/bin/env bash
# `/pickup` and the queue skill's list in Antigravity, on a stand-in API. The sessions may run `node`,
# which runs any code, so the agent under test has a shell, and this stage alone lifts Docker's seccomp
# filter, under which agy's command sandbox can't start. The agent can reach the Google sign-in in the
# volume pc-test-agy-home, which must belong to an account with no projects and no billing. Never point
# this stage at an account's notes or at text a stranger wrote.
#
#   tests/containers/agy-skills.sh [<commit> | --tree]   (HEAD by default; --tree installs the tree)

set -euo pipefail

volume=pc-test-agy-home
if ! docker volume inspect "$volume" > /dev/null 2>&1; then
  echo "no sign-in volume $volume: run agy once in the image and sign in:" >&2
  echo "  docker run -it --rm -v $volume:/home/tester/.gemini pc-test-agy agy" >&2
  exit 1
fi
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
docker run --rm --label program-clerk.test=1 --name "pc-test-agy-skills-$$" \
  --security-opt seccomp=unconfined \
  --add-host api.programclerk.dev:127.0.0.1 \
  -v "$volume:/home/tester/.gemini" \
  -v "$repo:/src:ro" -e REF="$ref" \
  pc-test-agy node /src/tests/containers/in-agy-skills.mjs
