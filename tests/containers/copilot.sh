#!/usr/bin/env bash
# Copilot CLI's probe: the latest Copilot CLI in the Copilot image, its sign-in read from the Docker
# volume pc-test-copilot-home and copied into a fresh home each run, a probe package on Agent Plugins
# 1.1 whose two hooks files record each call, and this repository's marketplace as a person adds it
# today (`in-copilot.mjs`). It shows which hooks file Copilot runs for such a package, their payloads,
# whether an edit carries the spec's file.modify profile, how a context line and a refusal are taken,
# and what today's marketplace installs; the service's name points at the container itself, so
# nothing reaches the real one. It spends three prompts of the signed-in account's Copilot allowance.
#
#   tests/containers/copilot.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)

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
  -v "$repo:/src:ro" -e REF="$ref" \
  pc-test-copilot node /src/tests/containers/in-copilot.mjs
