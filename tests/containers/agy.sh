#!/usr/bin/env bash
# The edit gate in Antigravity, on a stand-in API: it allows, refuses, and fails open; then a made-up
# key renews in a process that outlives its session. It spends the usage of the Google sign-in in the
# Docker volume pc-test-agy-home, made once with an interactive `agy` in the image.
#
#   tests/containers/agy.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#   STAGE=limits runs the plugin's scripts with Antigravity's terminal sandbox on, STAGE=reflect what
#   /pc reflect runs over sessions typed there, and STAGE=sweep what a whole /sweep runs, each in its
#   terminal interface with a stand-in model: no sign-in and no network, at no cost.

set -euo pipefail

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
if [[ ${STAGE:-} =~ ^(limits|reflect|sweep)$ ]]; then
  # Docker's own limits keep the sandbox from making the namespaces it is, and its /proc.
  exec docker run --rm --label program-clerk.test=1 --name "pc-test-agy-$$" --network none \
    --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
    --security-opt systempaths=unconfined \
    -v "$repo:/src:ro" -e REF="$ref" -e STAGE \
    pc-test-agy node "/src/tests/containers/in-agy-$STAGE.mjs"
fi
volume=pc-test-agy-home
if ! docker volume inspect "$volume" > /dev/null 2>&1; then
  echo "no sign-in volume $volume: run agy once in the image and sign in:" >&2
  echo "  docker run -it --rm -v $volume:/home/tester/.gemini pc-test-agy agy" >&2
  exit 1
fi
# A made-up machine ID, which a renewal needs; the image has none, and the key and the API are made up.
machine=$(mktemp)
trap 'rm -f "$machine"' EXIT
printf '%s\n' 0123456789abcdef0123456789abcdef > "$machine"
docker run --rm --label program-clerk.test=1 --name "pc-test-agy-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  -v "$volume:/home/tester/.gemini" \
  -v "$machine:/etc/machine-id:ro" \
  -v "$repo:/src:ro" -e REF="$ref" \
  pc-test-agy node /src/tests/containers/in-agy.mjs
