#!/usr/bin/env bash
# Kiro's probe: the latest kiro-cli in the Kiro image, signed in from the Docker volume
# pc-test-kiro-home, and a probe Power on Agent Plugins 1.1 whose hooks record each call and whose
# MCP server is the plugin's bridge on a stand-in endpoint (`in-kiro.mjs`). It shows whether a
# Power's hooks run before its keywords activate it, what they receive, and `kiro-cli whoami` around
# each session, for the credits they cost; it spends that account's credits, three short prompts. It
# runs the bridge and the recording hook from the working tree as mounted.
#
#   tests/containers/kiro.sh

set -euo pipefail

volume=pc-test-kiro-home
if ! docker volume inspect "$volume" > /dev/null 2>&1; then
  echo "no sign-in volume $volume: install kiro-cli in the image once and sign in:" >&2
  echo "  docker run -it --rm -v $volume:/home/tester/.local/share/kiro-cli pc-test-kiro bash -c 'curl -fsSL https://cli.kiro.dev/install | bash -s -- --no-modify-path && ~/.local/bin/kiro-cli login --use-device-flow'" >&2
  exit 1
fi
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
docker run --rm --label program-clerk.test=1 --name "pc-test-kiro-$$" \
  -v "$volume:/home/tester/.local/share/kiro-cli" \
  -v "$repo:/src:ro" \
  pc-test-kiro node /src/tests/containers/in-kiro.mjs
