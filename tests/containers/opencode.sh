#!/usr/bin/env bash
# The OpenCode stage on a stand-in API, once for OpenCode 1 and once for OpenCode 2: each container
# installs the latest release of its version, adds the plugin from a Git spec of a commit of this
# checkout as a person adds it from GitHub, and runs two headless sessions on a model on OpenRouter.
# It shows the plugin loading, its start lines and skills reaching the model, the edit gate refusing an
# edit while another holder has the lease, and the requests the plugin's hooks make. The OpenRouter
# key comes from OPENROUTER_API_KEY in ~/.env and goes into each container's environment alone; the
# service's name points at the container itself, so nothing reaches the real one. Needs the image
# pc-test-base (tests/containers/build.sh).
#
#   tests/containers/opencode.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#   MODEL=openrouter/<provider>/<model> picks another model; deepseek-v4.1-flash by default.

set -euo pipefail

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
key=$(sed -n -E 's/^(export[[:space:]]+)?OPENROUTER_API_KEY=//p' "$HOME/.env" | head -n 1 | tr -d "\"'")
if [[ -z $key ]]; then
  echo "no OPENROUTER_API_KEY in ~/.env" >&2
  exit 1
fi
runs=0
for major in 1 2; do
  if OPENROUTER_API_KEY=$key docker run --rm --label program-clerk.test=1 \
    --name "pc-test-opencode-$major-$$" --add-host api.programclerk.dev:127.0.0.1 \
    -e OPENROUTER_API_KEY -e OPENCODE_MAJOR="$major" \
    -e MODEL="${MODEL:-openrouter/deepseek/deepseek-v4.1-flash-1017}" \
    -v "$repo:/src:ro" -e REF="$ref" \
    pc-test-base node /src/tests/containers/in-opencode.mjs; then
    runs=$((runs + 1))
  else
    echo "== OpenCode $major: the container ended with an error"
  fi
done
echo "== $runs of 2 versions ran to their end"
((runs == 2))
