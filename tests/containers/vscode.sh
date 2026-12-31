#!/usr/bin/env bash
# The plugin in a Copilot chat of VS Code, on a virtual display, with a stand-in API and a stand-in model: no
# sign-in, at no cost. VS Code runs a build of Copilot's runtime of its own, which copilot.sh doesn't.
#
#   tests/containers/vscode.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#   SHOTS=<folder> keeps a picture of the window there after each prompt.
#
# The stage drives the window by what it shows, through the debugging port, so a new version can move what
# it looks for: it then says what it did not find.

set -euo pipefail

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
stage_among ''
ref=$(ref_of "$repo" "${1:-}")
shots=()
[[ -n ${SHOTS:-} ]] && shots=(-v "$(realpath "$SHOTS"):/shots")
docker run --rm --init --label program-clerk.test=1 --name "pc-test-vscode-$$" --shm-size 1g \
  --add-host api.programclerk.dev:127.0.0.1 \
  "${shots[@]}" \
  -v "$repo:/src:ro" -e REF="$ref" \
  pc-test-vscode dbus-run-session -- node /src/tests/containers/in-vscode.mjs
