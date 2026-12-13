#!/usr/bin/env bash
# Copilot CLI on a stand-in API: an edit allowed, one refused under another holder's lease, and one whose
# `node` fails. It spends three prompts of the Copilot allowance of the account signed in on the Docker
# volume pc-test-copilot-home, made once with `copilot login --device-code` in the image.
#
#   tests/containers/copilot.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#   STAGE=node-fails runs the session whose `node` fails alone, for one prompt.
#   STAGE=questions shows what Copilot asks a person about the plugin's scripts, in its terminal
#   interface with a stand-in model: no sign-in, at no cost.

set -euo pipefail

volume=pc-test-copilot-home
signin=(-v "$volume:/home/tester/.copilot:ro")
inside=in-copilot.mjs
if [[ ${STAGE:-} == questions ]]; then
  signin=()
  inside=in-copilot-questions.mjs
elif ! docker volume inspect "$volume" > /dev/null 2>&1; then
  echo "no sign-in volume $volume: sign Copilot CLI in once, in a terminal of your own:" >&2
  echo "  docker run -it --rm -v $volume:/home/tester/.copilot pc-test-copilot bash -c 'npm install -g --prefix ~/.local @github/copilot && copilot login --device-code'" >&2
  exit 1
fi
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
docker run --rm --label program-clerk.test=1 --name "pc-test-copilot-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  "${signin[@]}" \
  -v "$repo:/src:ro" -e REF="$ref" -e STAGE="${STAGE:-}" \
  pc-test-copilot node "/src/tests/containers/$inside"
