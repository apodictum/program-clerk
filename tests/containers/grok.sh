#!/usr/bin/env bash
# The Grok Build stage on a stand-in API: the plugin installed by Claude Code from a commit of this
# checkout, the latest grok installed into its sign-in volume, and one headless session that creates
# a file and edits it. It shows what grok gives a Claude Code hook on each event, the edit tools'
# names, the requests the plugin's hooks make, and which of a hook's answers reach the model: a
# recording hook answers in each form a harness may read as context, and the session quotes every
# [pc] line it was given. It runs as the Grok sign-in kept in the Docker volume pc-test-grok-home and
# spends that account's requests; the session it makes is deleted at the end. The service's name
# points at the container itself, so nothing reaches the real one.
#
#   tests/containers/grok.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)

set -euo pipefail

volume=pc-test-grok-home
if ! docker volume inspect "$volume" > /dev/null 2>&1; then
  echo "no sign-in volume $volume: install grok in the image once and sign in:" >&2
  echo "  docker run -it --rm -v $volume:/home/tester/.grok pc-test-grok bash -c 'curl -fsSL https://x.ai/cli/unified/install.sh | bash && ~/.local/bin/grok login'" >&2
  exit 1
fi
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
docker run --rm --label program-clerk.test=1 --name "pc-test-grok-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  -v "$volume:/home/tester/.grok" \
  -v "$repo:/src:ro" -e REF="$ref" \
  pc-test-grok node /src/tests/containers/in-grok.mjs
