#!/usr/bin/env bash
# Codex on a stand-in API. The routes, with no sign-in and at no cost: which hooks and skills Codex runs
# from this repository added as a marketplace and from the Agent Plugins package. The recorder, one
# prompt, keeps each hook's payload. The port, three prompts: an edit allowed, one refused under another
# holder's lease, and one whose `node` fails. Prompts are the ChatGPT account's signed in on the Docker
# volume pc-test-codex-home, made once with `codex login --device-auth` in the image, after device code
# sign-in is turned on in the account's security settings, and turned off again after.
#
#   tests/containers/codex.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#   STAGE=routes runs the routes alone, with no sign-in; STAGE=port, the routes and the port.
#   STAGE=limits runs the plugin's scripts under Codex's default sandbox and approvals, and STAGE=sessions
#   shows whose the checkout is between sessions, each in its terminal interface with a stand-in model: no
#   sign-in, at no cost.
#   STAGE=reflect runs /pc reflect whole, over three made-up sessions: one prompt, whose agent reads
#   them. PROMPT replaces the prompt, and LONG=<n> puts n exchanges of ordinary work in each session.
#   REJECTED="## <title>" is a rule the person rejected.
#   STAGE=sweep runs /sweep whole, over five suggestions of three kinds: one prompt, whose lead starts
#   the passes' agents. STAGE=wrap runs three prompts: /pickup, a small piece of work with /wrap, and
#   /pickup again.

set -euo pipefail

. "$(dirname "$0")/lib.sh"
stage_among '' routes port limits sessions reflect sweep wrap
volume=pc-test-codex-home
signin=(-v "$volume:/home/tester/codex-signin")
if [[ ${STAGE:-} =~ ^(routes|limits|sessions)$ ]]; then
  signin=()
elif ! docker volume inspect "$volume" > /dev/null 2>&1; then
  echo "no sign-in volume $volume: turn on device code sign-in in your ChatGPT account's security settings, then sign Codex in once, in a terminal of your own:" >&2
  echo "  docker run -it --rm -v $volume:/home/tester/codex-signin -e CODEX_HOME=/home/tester/codex-signin pc-test-codex bash -c 'npm install -g --prefix ~/.local @openai/codex && codex login -c cli_auth_credentials_store=file --device-auth'" >&2
  echo "then turn device code sign-in off again: the volume keeps its sign-in, and the setting lets anyone who sends you a code ask you to approve their machine." >&2
  echo "or run STAGE=routes, STAGE=limits, or STAGE=sessions $0 for the parts that need none." >&2
  exit 1
fi
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
ref=$(ref_of "$repo" "${1:-}")
inside=in-codex.mjs
[[ ${STAGE:-} =~ ^(reflect|sweep|wrap)$ ]] && inside=in-codex-skills.mjs
[[ ${STAGE:-} =~ ^(limits|sessions)$ ]] && inside=in-codex-$STAGE.mjs
# Docker's own limits keep Codex from making the namespaces its sandbox is.
limits=(--security-opt seccomp=unconfined --security-opt apparmor=unconfined)
docker run --rm --init --label program-clerk.test=1 --name "pc-test-codex-$$" \
  "${limits[@]}" \
  --add-host api.programclerk.dev:127.0.0.1 \
  "${signin[@]}" \
  -v "$repo:/src:ro" -e REF="$ref" -e STAGE="${STAGE:-}" -e PROMPT="${PROMPT:-}" -e LONG="${LONG:-}" -e REJECTED="${REJECTED:-}" \
  pc-test-codex node "/src/tests/containers/$inside"
