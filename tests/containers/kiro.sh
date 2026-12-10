#!/usr/bin/env bash
# The Kiro stage on a stand-in API: the latest kiro-cli in the Kiro image, signed in from the Docker
# volume pc-test-kiro-home, the plugin's Agent Plugins package installed as a Power from a commit of
# this checkout, a recording Power beside it that keeps each tool call's payload, and three headless
# sessions (`in-kiro.mjs`). It shows the start's lines reaching the model, the lease claimed, the
# edit gate refusing an edit and a write while another holder has the lease, what an edit does when
# the PATH's `node` fails to run the gate, whether each edit carries the spec's file.modify profile, and
# the requests the hooks make; the service's name points at the container itself, so nothing reaches
# the real one. It spends that account's credits, three prompts, one with STAGE=node-fails.
#
#   tests/containers/kiro.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#   STAGE=node-fails runs the session whose `node` fails alone.

set -euo pipefail

volume=pc-test-kiro-home
if ! docker volume inspect "$volume" > /dev/null 2>&1; then
  echo "no sign-in volume $volume: install kiro-cli in the image once and sign in:" >&2
  echo "  docker run -it --rm -v $volume:/home/tester/.local/share/kiro-cli pc-test-kiro bash -c 'curl -fsSL https://cli.kiro.dev/install | bash -s -- --no-modify-path && ~/.local/bin/kiro-cli login --use-device-flow'" >&2
  exit 1
fi
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
docker run --rm --label program-clerk.test=1 --name "pc-test-kiro-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  -v "$volume:/home/tester/.local/share/kiro-cli" \
  -v "$repo:/src:ro" -e REF="$ref" -e STAGE="${STAGE:-}" \
  pc-test-kiro node /src/tests/containers/in-kiro.mjs
