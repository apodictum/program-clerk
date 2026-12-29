#!/usr/bin/env bash
# The plugin in the GitHub Copilot app, on a virtual display, with a stand-in API and a stand-in model, so it
# spends none of the account's allowance. The app starts no session without a GitHub sign-in, which the
# Docker volume pc-test-copilot-app-home keeps: STAGE=signin makes it, once, in a terminal of your own.
#
#   tests/containers/copilot-app.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#
# The sign-in can write to every repository of its account, so delete the volume once the stage has run, and
# revoke the app at https://github.com/settings/applications.
#
# The stage drives the app by the socket its window uses, which no document describes: a new version of the
# app can change it, and the stage then says which message failed.

set -euo pipefail

volume=pc-test-copilot-app-home
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
stage_among '' signin
mount=(-v "$volume:/home/tester/signed-in:ro")
inside=in-copilot-app.mjs
if [[ ${STAGE:-} == signin ]]; then
  mount=(-v "$volume:/home/tester/signed-in")
  inside=in-copilot-app-signin.mjs
elif ! docker volume inspect "$volume" > /dev/null 2>&1; then
  echo "no sign-in volume $volume: run STAGE=signin $0 once, in a terminal of your own" >&2
  exit 1
fi
ref=$(ref_of "$repo" "${1:-}")
docker run --rm --init --label program-clerk.test=1 --name "pc-test-copilot-app-$$" --shm-size 1g \
  --add-host api.programclerk.dev:127.0.0.1 \
  "${mount[@]}" \
  -v "$repo:/src:ro" -e REF="$ref" -e STAGE="${STAGE:-}" \
  pc-test-copilot-app dbus-run-session -- node "/src/tests/containers/$inside"
