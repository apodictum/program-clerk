#!/usr/bin/env bash
# Grok Build's grok on a stand-in API: what it gives a Claude Code hook on each event, which of a hook's
# answers reach its model, and whether it runs the plugin's headersHelper. It spends the requests of the
# Grok sign-in in the Docker volume pc-test-grok-home, and deletes its sessions.
#
#   tests/containers/grok.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#   STAGE=sessions shows whose the checkout is between sessions, STAGE=reflect what /pc reflect reads of
#   them, and STAGE=sweep a whole /sweep, each in grok's terminal interface with a stand-in model: no
#   sign-in, at no cost.

set -euo pipefail

. "$(dirname "$0")/lib.sh"
stage_among '' sessions reflect sweep
volume=pc-test-grok-home
image=pc-test-grok
signin=(-v "$volume:/home/tester/.grok")
inside=in-grok.mjs
if [[ ${STAGE:-} =~ ^(sessions|reflect|sweep)$ ]]; then
  # a new home, and the image grok's own builds on
  image=pc-test-claude
  signin=()
  inside=in-grok-$STAGE.mjs
elif ! docker volume inspect "$volume" > /dev/null 2>&1; then
  echo "no sign-in volume $volume: install grok in the image once and sign in:" >&2
  echo "  docker run -it --rm -v $volume:/home/tester/.grok pc-test-grok bash -c 'curl -fsSL https://x.ai/cli/unified/install.sh | bash && ~/.local/bin/grok login'" >&2
  exit 1
fi
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
ref=$(ref_of "$repo" "${1:-}")
docker run --rm --init --label program-clerk.test=1 --name "pc-test-grok-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  "${signin[@]}" \
  -v "$repo:/src:ro" -e REF="$ref" -e STAGE="${STAGE:-}" \
  "$image" node "/src/tests/containers/$inside"
