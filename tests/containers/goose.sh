#!/usr/bin/env bash
# Goose on a stand-in API: what its hooks receive, the start's banner, AGENT_SESSION_ID, and the edit
# gate refusing an edit under another holder's lease. The model is on OpenRouter, its key
# OPENROUTER_API_KEY in ~/.env, which goes into the container's environment alone. Needs the image
# pc-test-base.
#
#   tests/containers/goose.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#   STAGE=skills runs skills.sh's measurement in place of the gate's sessions.
#   STAGE=reflect runs what /pc reflect does over sessions typed in Goose's terminal, with a stand-in
#   model: no key, no network, at no cost. STAGE=sweep runs what a whole /sweep does, and STAGE=sessions
#   shows whose the checkout is between sessions, after one's terminal closes too, the same way.
#   SIGNED=1 with STAGE=reflect, sweep, or wrap runs that command whole on a real model, a free one by
#   default, and ends itself at SPEND_MAX dollars, 1 by default, or at SPEND_UNTIL, the key's usage.
#   NOTES=<n> has the sweep summarize that many notes, 3 by default.
#   MODEL=<provider>/<model> picks another OpenRouter model; deepseek-v4.1-flash by default.

set -euo pipefail

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
if [[ ${SIGNED:-} == 1 ]]; then
  stage_among reflect sweep wrap
else
  stage_among '' skills reflect sweep sessions
fi
ref=$(ref_of "$repo" "${1:-}")
key=$(sed -n -E 's/^(export[[:space:]]+)?OPENROUTER_API_KEY=//p' "$HOME/.env" 2> /dev/null | head -n 1 | tr -d "\"'") || key=
if [[ -z $key && ( ${SIGNED:-} == 1 || ! ${STAGE:-} =~ ^(reflect|sweep|sessions)$ ) ]]; then
  echo "no OPENROUTER_API_KEY in ~/.env" >&2
  exit 1
fi
if [[ ${SIGNED:-} == 1 ]]; then set_ceiling "$key"; fi

cache=${XDG_CACHE_HOME:-$HOME/.cache}/program-clerk/goose
case $(uname -m) in
  aarch64 | arm64) arch=aarch64 ;;
  *) arch=x86_64 ;;
esac
asset=goose-$arch-unknown-linux-gnu.tar.gz
# A stall ends after 30 seconds under 1 KB/s, and curl tries again thrice, waiting longer each time.
stall_cap=(--connect-timeout 20 --speed-limit 1024 --speed-time 30 --retry 3)
mkdir -p "$cache"
# Stages that run side by side would write one download at once.
exec 9> "$cache/.lock"
flock 9
releases=$(curl -fsSL "${stall_cap[@]}" 'https://api.github.com/repos/aaif-goose/goose/releases?per_page=30')
# A release can come out before its CLI does (1.62.0 carried the ACP server alone), so the newest
# release with the asset.
tag=$(ASSET=$asset node -e '
  const releases = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  const found = releases.find(r => !r.prerelease && r.assets.some(a => a.name === process.env.ASSET));
  if (found) console.log(found.tag_name);
' <<< "$releases")
if [[ -z $tag ]]; then
  echo "no Goose release among the latest thirty carries $asset" >&2
  exit 1
fi
dir=$cache/$tag
if [[ ! -x $dir/goose ]]; then
  mkdir -p "$dir"
  # Goose's asset has come down at 27 KB/s where OpenCode's took a second, so a stopped run's part is
  # kept and the next run goes on from it.
  curl -fsSL "${stall_cap[@]}" -C - -o "$dir/goose.tar.gz" \
    "https://github.com/aaif-goose/goose/releases/download/$tag/$asset"
  tar xzf "$dir/goose.tar.gz" -C "$dir"
  rm -f "$dir/goose.tar.gz"
fi
for old in "$cache"/v*; do
  if [[ $old != "$dir" ]]; then rm -rf "${old:?}"; fi
done
exec 9>&-

if [[ ${SIGNED:-} == 1 ]]; then
  OPENROUTER_API_KEY=$key docker run --rm --init --label program-clerk.test=1 --name "pc-test-goose-$$" \
    --add-host api.programclerk.dev:127.0.0.1 \
    -e OPENROUTER_API_KEY -e SPEND_UNTIL="$SPEND_UNTIL" \
    -e MODEL="${MODEL:-nvidia/nemotron-3-ultra-550b-a55b:free}" -e STAGE -e PROMPT -e NOTES="${NOTES:-3}" -e LONG \
    -e REF="$ref" -v "$dir:/goose:ro" -v "$repo:/src:ro" \
    pc-test-base node /src/tests/containers/in-goose-skills.mjs
  exit
fi

if [[ ${STAGE:-} =~ ^(reflect|sweep|sessions)$ ]]; then
  docker run --rm --init --label program-clerk.test=1 --name "pc-test-goose-$$" --network none \
    -e STAGE -e REF="$ref" -v "$dir:/goose:ro" -v "$repo:/src:ro" \
    pc-test-base node "/src/tests/containers/in-goose-$STAGE.mjs"
  exit
fi

OPENROUTER_API_KEY=$key docker run --rm --init --label program-clerk.test=1 --name "pc-test-goose-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  -e OPENROUTER_API_KEY -e MODEL="${MODEL:-deepseek/deepseek-v4.1-flash-1017}" -e STAGE="${STAGE:-gate}" \
  -v "$dir:/goose:ro" -e GOOSE_BIN=/goose/goose \
  -v "$repo:/src:ro" -e REF="$ref" \
  pc-test-base node /src/tests/containers/in-goose.mjs
