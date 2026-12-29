#!/usr/bin/env bash
# The edit gate in Antigravity, on a stand-in API: it allows, refuses, and fails open; then a made-up
# key renews in a process that outlives its session. It spends the usage of the Google sign-in in the
# Docker volume pc-test-agy-home, made once with an interactive `agy` in the image.
#
#   tests/containers/agy.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#   STAGE=limits runs the plugin's scripts with Antigravity's terminal sandbox on, STAGE=reflect what
#   /pc reflect runs over sessions typed there, STAGE=sweep what a whole /sweep runs, and STAGE=sessions
#   shows whose the checkout is between sessions, each in its terminal interface with a stand-in model: no
#   sign-in and no network, at no cost.
#   SIGNED=1 with STAGE=reflect, sweep, or wrap runs that command whole on a real model, on the sign-in's
#   quota, which a free account's one small sweep can use up for a week: NOTES=<n> has it summarize that many
#   notes, 3 by default. The agent has a shell, three of Docker's limits are off, and the sign-in is in its
#   reach, so never point it at an account's notes or at a stranger's text. The volume keeps no session of the
#   run.

set -euo pipefail

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
if [[ ${SIGNED:-} == 1 ]]; then
  stage_among reflect sweep wrap
else
  stage_among '' limits reflect sweep sessions
fi
ref=$(ref_of "$repo" "${1:-}")
if [[ ${SIGNED:-} != 1 && -n ${STAGE:-} ]]; then
  # Docker's own limits keep the sandbox from making the namespaces it is, and its /proc.
  exec docker run --rm --init --label program-clerk.test=1 --name "pc-test-agy-$$" --network none \
    --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
    --security-opt systempaths=unconfined \
    -v "$repo:/src:ro" -e REF="$ref" -e STAGE \
    pc-test-agy node "/src/tests/containers/in-agy-$STAGE.mjs"
fi
volume=pc-test-agy-home
if ! docker volume inspect "$volume" > /dev/null 2>&1; then
  echo "no sign-in volume $volume: run agy once in the image and sign in:" >&2
  echo "  docker run -it --rm -v $volume:/home/tester/.gemini pc-test-agy agy" >&2
  exit 1
fi
if [[ ${SIGNED:-} == 1 ]]; then
  # Over the volume's own: its settings, its prompt history, and its conversations.
  work=$(mktemp -d)
  trap 'rm -rf "${work:?}"' EXIT
  mkdir "$work/brain" "$work/conversations"
  : > "$work/history.jsonl"
  printf '%s\n' '{"trustedWorkspaces": ["/home/tester/work/pc-test-sandbox"]}' > "$work/settings.json"
  over=()
  for name in brain conversations history.jsonl settings.json; do
    over+=(-v "$work/$name:/home/tester/.gemini/antigravity-cli/$name")
  done
  docker run --rm --init --label program-clerk.test=1 --name "pc-test-agy-$$" \
    --add-host api.programclerk.dev:127.0.0.1 \
    --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
    --security-opt systempaths=unconfined \
    -v "$volume:/home/tester/.gemini" "${over[@]}" \
    -v "$repo:/src:ro" -e REF="$ref" -e STAGE -e NOTES="${NOTES:-3}" -e MODEL -e PROMPT \
    pc-test-agy node /src/tests/containers/in-agy-skills.mjs
  exit
fi
# A made-up machine ID, which a renewal needs; the image has none, and the key and the API are made up.
machine=$(mktemp)
trap 'rm -f "$machine"' EXIT
printf '%s\n' 0123456789abcdef0123456789abcdef > "$machine"
docker run --rm --init --label program-clerk.test=1 --name "pc-test-agy-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  -v "$volume:/home/tester/.gemini" \
  -v "$machine:/etc/machine-id:ro" \
  -v "$repo:/src:ro" -e REF="$ref" \
  pc-test-agy node /src/tests/containers/in-agy.mjs
