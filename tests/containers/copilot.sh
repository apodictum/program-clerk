#!/usr/bin/env bash
# The Copilot stage on a stand-in API: the latest Copilot CLI in the Copilot image, its sign-in read
# from the Docker volume pc-test-copilot-home and copied into a fresh home each run, the plugin
# installed from a commit of this checkout as a person adds it, by the marketplace that names the
# Agent Plugins package, and three headless sessions (`in-copilot.mjs`). It shows the start's lines
# reaching the model, the lease claimed, the edit gate refusing an edit and a new file while another
# holder has the lease, and an edit going through when the PATH's `node` fails to run the gate; the
# service's name points at the container itself, so nothing reaches the real one. It spends three
# prompts of the signed-in account's Copilot allowance, one with STAGE=node-fails.
#
#   tests/containers/copilot.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#   STAGE=node-fails runs the session whose `node` fails alone.

set -euo pipefail

volume=pc-test-copilot-home
if ! docker volume inspect "$volume" > /dev/null 2>&1; then
  echo "no sign-in volume $volume: sign Copilot CLI in once, in a terminal of your own:" >&2
  echo "  docker run -it --rm -v $volume:/home/tester/.copilot pc-test-copilot bash -c 'npm install -g --prefix ~/.local @github/copilot && copilot login --device-code'" >&2
  exit 1
fi
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
docker run --rm --label program-clerk.test=1 --name "pc-test-copilot-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  -v "$volume:/home/tester/.copilot:ro" \
  -v "$repo:/src:ro" -e REF="$ref" -e STAGE="${STAGE:-}" \
  pc-test-copilot node /src/tests/containers/in-copilot.mjs
