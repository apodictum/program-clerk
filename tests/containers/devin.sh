#!/usr/bin/env bash
# The Devin probe on a stand-in API (`in-devin.mjs`): the latest Devin CLI in the Devin image, signed
# in from the Docker volume pc-test-devin-home, which also keeps the CLI's installs. The check, one
# prompt: whether the account the volume holds runs `devin -p` at all. The recorder, one prompt more:
# recording plugins whose hooks files differ in shape and place, and this plugin from a commit of this
# checkout, whose root hooks.json is Antigravity's, each installed on this machine alone, then a
# session that creates a file, edits it, creates two that the recorders refuse, one by a JSON answer
# and one by exit 2, prints Devin's variables, and quotes its `[pc]` lines. The port, three prompts:
# Devin's package, devin/program-clerk, from the commit, its bridge on the stand-in API, in a session
# that creates and edits a file, one that tries an edit and a new file while another holder has the
# lease, and one whose `node` fails. The service's name points at the container itself, so nothing
# reaches the real one.
#
#   tests/containers/devin.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#   STAGE=check, STAGE=recorder, or STAGE=port runs that one alone.

set -euo pipefail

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
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
docker run --rm --label program-clerk.test=1 --name "pc-test-devin-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  "${mount[@]}" \
  -v "$repo:/src:ro" -e REF="$ref" -e STAGE="${STAGE:-}" \
  pc-test-devin node /src/tests/containers/in-devin.mjs
