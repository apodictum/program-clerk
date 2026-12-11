#!/usr/bin/env bash
# The Codex probe on a stand-in API (`in-codex.mjs`): the latest Codex CLI in the Codex image, the
# plugin from a commit of this checkout, and a recording plugin. The routes need no sign-in: each
# install's `codex exec` runs on a made-up API key, which fails at the model and spends nothing, and
# shows which of the plugin's hooks and skills Codex runs, this repository added as a marketplace and
# the Agent Plugins package. The recorder's session and the port's sessions spend prompts of the
# ChatGPT account signed in on the Docker volume pc-test-codex-home, whose sign-in each run copies
# into a fresh home and saves back when Codex refreshed it: one for the recorder, three for the
# port. The service's name points at the container itself, so nothing reaches the real one.
#
#   tests/containers/codex.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#   STAGE=routes runs the routes alone, with no sign-in; STAGE=port, the routes and the port.

set -euo pipefail

volume=pc-test-codex-home
signin=()
if docker volume inspect "$volume" > /dev/null 2>&1; then
  signin=(-v "$volume:/home/tester/codex-signin")
elif [[ ${STAGE:-} != routes ]]; then
  echo "no sign-in volume $volume: turn on device code sign-in in your ChatGPT account's security settings, then sign Codex in once, in a terminal of your own:" >&2
  echo "  docker run -it --rm -v $volume:/home/tester/codex-signin -e CODEX_HOME=/home/tester/codex-signin pc-test-codex bash -c 'npm install -g --prefix ~/.local @openai/codex && codex login -c cli_auth_credentials_store=file --device-auth'" >&2
  echo "then turn device code sign-in off again: the volume keeps its sign-in, and the setting lets anyone who sends you a code ask you to approve their machine." >&2
  echo "or run STAGE=routes $0 for the part that needs none." >&2
  exit 1
fi
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
docker run --rm --label program-clerk.test=1 --name "pc-test-codex-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  "${signin[@]}" \
  -v "$repo:/src:ro" -e REF="$ref" -e STAGE="${STAGE:-}" \
  pc-test-codex node /src/tests/containers/in-codex.mjs
