#!/usr/bin/env bash
# One Antigravity session against the real server: the plugin installed from a commit of this checkout,
# less its MCP server, the hooks' key saved from ~/.config/program-clerk-test/key through stdin with
# scripts/key.mjs, and the session run as the Google sign-in in the Docker volume pc-test-agy-home. It
# works in the throwaway project pc-test-sandbox and writes there a lease, which it releases at the end;
# Antigravity keeps no session record. It reads none of the volume's files, and takes the plugin out
# of it at the end.
#
#   tests/containers/agy-account.sh [<commit> | --tree]   (HEAD by default; --tree installs the tree)

set -euo pipefail

volume=pc-test-agy-home
key="$HOME/.config/program-clerk-test/key"
test -r "$key" || { echo "no key at $key" >&2; exit 1; }
if ! docker volume inspect "$volume" > /dev/null 2>&1; then
  echo "no sign-in volume $volume: run agy once in the image and sign in:" >&2
  echo "  docker run -it --rm -v $volume:/home/tester/.gemini pc-test-agy agy" >&2
  exit 1
fi
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
docker run --rm -i --label program-clerk.test=1 --name "pc-test-agy-account-$$" \
  -v "$volume:/home/tester/.gemini" \
  -v "$repo:/src:ro" -e REF="$ref" \
  pc-test-agy node /src/tests/containers/in-agy-account.mjs < "$key"
