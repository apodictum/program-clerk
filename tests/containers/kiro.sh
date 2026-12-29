#!/usr/bin/env bash
# Kiro's CLI on a stand-in API: an edit allowed, one refused under another holder's lease, one whose
# `node` fails, and whether each edit carries the standard's file.modify profile. It spends three prompts
# of the credits of the account signed in on the Docker volume pc-test-kiro-home, made once with
# `kiro-cli login --use-device-flow` in the image.
#
#   tests/containers/kiro.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#   STAGE=node-fails runs the session whose `node` fails alone, for one prompt.
#   STAGE=questions shows the plugin's one question, and what a yes and a no to it change.
#   STAGE=hold calls the account's tools before, during, and after a /pc reflect, in one prompt.
#   STAGE=reflect, STAGE=sweep, and STAGE=wrap type that command whole in Kiro's terminal, at its default
#   permissions, and count each question Kiro puts. NOTES=<n> has the sweep summarize that many notes, 3 by
#   default. MODEL=<model> picks another of the plan's; qwen3-coder-next, its cheapest, by default.

set -euo pipefail

. "$(dirname "$0")/lib.sh"
stage_among '' node-fails questions hold reflect sweep wrap
volume=pc-test-kiro-home
if ! docker volume inspect "$volume" > /dev/null 2>&1; then
  echo "no sign-in volume $volume: install kiro-cli in the image once and sign in:" >&2
  echo "  docker run -it --rm -v $volume:/home/tester/.local/share/kiro-cli pc-test-kiro bash -c 'curl -fsSL https://cli.kiro.dev/install | bash -s -- --no-modify-path && ~/.local/bin/kiro-cli login --use-device-flow'" >&2
  exit 1
fi
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
ref=$(ref_of "$repo" "${1:-}")
stage=in-kiro
if [[ ${STAGE:-} =~ ^(reflect|sweep|wrap)$ ]]; then stage=in-kiro-skills; fi
if [[ ${STAGE:-} =~ ^(hold|questions)$ ]]; then stage=in-kiro-$STAGE; fi
docker run --rm --init --label program-clerk.test=1 --name "pc-test-kiro-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  -v "$volume:/home/tester/.local/share/kiro-cli" \
  -v "$repo:/src:ro" -e REF="$ref" -e STAGE="${STAGE:-}" \
  -e MODEL -e PROMPT -e LONG -e NOTES="${NOTES:-3}" \
  pc-test-kiro node "/src/tests/containers/$stage.mjs"
