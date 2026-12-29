#!/usr/bin/env bash
# Devin on a stand-in API. The check, one prompt: whether the account runs `devin -p` at all. The
# recorder, one prompt: plugins whose hooks files differ in shape and place, each keeping its payloads
# or refusing a file. The session, seven short prompts on the cheapest models: what `apply_patch`
# sends, and which DEVIN_TRACEPARENT a run, a resumed one, a fresh one, and an interactive one with a
# /clear have. The port, three prompts: an edit allowed, one refused under another holder's
# lease, and one whose `node` fails. The sign-in and the CLI's installs are on the Docker volume
# pc-test-devin-home; with none there, the script prints the command that signs it in.
#
#   tests/containers/devin.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#   STAGE=check, STAGE=recorder, STAGE=session, or STAGE=port runs that one alone.
#   STAGE=reflect runs /pc reflect whole, over three made-up sessions, in Devin's terminal interface at its
#   default permissions, STAGE=sweep /sweep over the first NOTES of 14 notes, 3 by default, and five
#   suggestions, with a call of the account's tools by an agent, and STAGE=wrap three prompts, each in a
#   session of its own: /pickup, a small piece of work with /wrap, and /pickup again. Each spends the
#   account's quota, and lists the questions Devin put. STAGE=sessions shows whose the checkout is between
#   two sessions, after one's window closes too, in some fifteen short prompts. PROMPT replaces the prompt, MODEL the model,
#   swe-2-flash-medium by default, and ANSWER=No the answer to the plugin's own question.

set -euo pipefail

. "$(dirname "$0")/lib.sh"
stage_among '' check recorder session port reflect sweep wrap sessions
volume=pc-test-devin-home
data=/home/tester/.local/share/devin
mount=(-v "$volume:$data")
cli=$data/cli/_versions/current/bin/devin
if ! docker run --rm "${mount[@]}" pc-test-devin test -f "$data/credentials.toml"; then
  # With no terminal, the install's closing `devin setup` fails at its sign-in, and only the
  # install is kept; the sign-in comes after, by the volume's own binary.
  if ! docker run --rm "${mount[@]}" pc-test-devin test -x "$cli"; then
    echo "installing the Devin CLI onto the volume $volume first; its download can take minutes" >&2
    docker run --rm "${mount[@]}" pc-test-devin bash -c 'curl -fsSL https://cli.devin.ai/install.sh | bash > /dev/null 2>&1; test -x '"$cli"
  fi
  echo "no Devin sign-in on the volume $volume: sign the CLI in once, in a terminal of your own." >&2
  echo "It prints a link to open in any browser, and asks for the token the page shows:" >&2
  echo "  docker run -it --rm ${mount[*]} pc-test-devin $cli auth login --force-manual-token-flow --process-model in-process" >&2
  exit 1
fi
inside=in-devin.mjs
[[ ${STAGE:-} =~ ^(reflect|sweep|wrap)$ ]] && inside=in-devin-skills.mjs
[[ ${STAGE:-} == sessions ]] && inside=in-devin-sessions.mjs
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
ref=$(ref_of "$repo" "${1:-}")
docker run --rm --init --label program-clerk.test=1 --name "pc-test-devin-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  "${mount[@]}" \
  -v "$repo:/src:ro" -e REF="$ref" -e STAGE="${STAGE:-}" -e PROMPT="${PROMPT:-}" -e MODEL="${MODEL:-}" -e ANSWER="${ANSWER:-}" \
  -e NOTES="${NOTES:-3}" \
  pc-test-devin node "/src/tests/containers/$inside"
