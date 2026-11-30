#!/usr/bin/env bash
# The Antigravity stage on a stand-in API: the plugin installed from a commit of this checkout, less its
# MCP server, and three short sessions that show the edit gate allow, refuse, and fail open. It runs as
# the Google sign-in kept in the Docker volume pc-test-agy-home and spends that account's usage; it
# reads none of the volume's files, and takes the plugin out of it at the end. The service's name
# points at the container itself, so nothing reaches the real one.
#
#   tests/containers/agy.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)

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
docker run --rm --label program-clerk.test=1 --name "pc-test-agy-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  -v "$volume:/home/tester/.gemini" \
  -v "$repo:/src:ro" -e REF="$ref" \
  pc-test-agy node /src/tests/containers/in-agy.mjs
