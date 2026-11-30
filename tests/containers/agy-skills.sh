#!/usr/bin/env bash
# The Antigravity stage for the skills that run the plugin's scripts: the plugin installed from a
# commit of this checkout, less its MCP server, and `/pickup` and the queue skill's list run on a
# stand-in API. The sessions may run `node` commands, which run any code, so the agent under test has
# a shell: Docker's seccomp filter is lifted for this stage alone, since agy's command sandbox can't
# start under it, and the agent can reach the Google sign-in in the volume pc-test-agy-home, which
# must belong to an account with no projects and no billing. Keep this stage on the stand-in: never
# point it at an account's notes or at text a stranger wrote. It takes the plugin out of the volume
# at the end.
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
